// SPDX-License-Identifier: AGPL-3.0-only
// SEAM1: the ONE interface between the device (collects facts, enforces) and the guard's decisions ("facts in, verdict out").
// Today `LocalDecisionClient` answers with the pure functions that always lived in this package; later a remote client answers from Acira's servers.
// Every field of every input type is CONTENT-FREE: enums, booleans, counts, registrable site names. No free text, no full address, no typed value, no page text.
// A comment per field says where the value comes from today. Methods are async on purpose (a remote client is a network call).
// Failure rule for every caller: a client that throws, times out or answers garbage means ASK the person (or block); it never means allow.
import type { AskDecision, AskFacts, AskPoint, ClearLevel, Clearance, ClearanceFacts } from '../policy/ask-model'
import type { AskedFlags } from '../policy/intent'
import type { PlanRowChoice, RequestedFacts, RequestedPairs, TaskPlan } from '../policy/task-decide'
import type { CarriedKind, EgressDecision } from '../quarantine/egress-decision'
import type { DoubtDecision, DoubtInput, HeldDoubtInput } from '../quarantine/ordinary'
import type { ClickEffectDecision, ClickEffectFeatures, ClickEffectTable } from '../quarantine/click-effects'
import type { TypingTrafficFeatures, TypingTrafficResult } from '../quarantine/typing-traffic'
import type { CaseRecord, TriggerRecord } from '../quarantine/case-record'
import type { EngineResult } from '../quarantine/engine'
import type { BacktestResult } from '../quarantine/backtest' // FIX4 (item 4)
import type { StoredFactRule } from '../quarantine/fact-rules' // FIX4
import type { FactView } from '../quarantine/fact-view' // FIX4
import type { Trigger } from '../contracts'
import type { SensitiveCategory } from '../policy/sensitive-sites' // CUT10 (row 12): the closed category the record names
import type { SeqHit, SeqRecord } from '../runtime/sequence-steps' // CUT10 (row 10): the closed pair names

export type { AskDecision, AskFacts, AskPoint, ClearLevel, Clearance }
export type { CarriedKind, ClickEffectDecision, ClickEffectFeatures, ClickEffectTable, DoubtDecision, EgressDecision, TypingTrafficFeatures, TypingTrafficResult }

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Group 1 (moved in SEAM1): the question model (`ask`) and the decision parts of learned answers (`answered`)
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** The person's clearance as plain arrays (a wire shape; the local client rebuilds the Map). Built from the person's own words + plan scope (runtime/ask-gate.ts `clearance`). */
export interface ClearanceFeatures {
  /** registrable site (or `mcp:<app>`) -> what the task clears there: policy/ask-model.ts `Clearance.sites` */
  sites: Array<[string, ClearLevel]>
  /** cross-site flows the person's words name: policy/ask-model.ts `Clearance.flows` (site names and booleans only) */
  flows: Clearance['flows']
}

/** One question to weigh: today's `decideAsk(facts, clearance, remembered)` call (runtime/ask-gate.ts `AskGate.decide`). */
export interface AskInput {
  /** shapes, sites and labels of this step / held input / page request: policy/ask-model.ts `AskFacts` (never values or page text; `trace` is test-only and ignored by the decision) */
  facts: AskFacts
  /** the person's clearance for this run: runtime/ask-gate.ts `AskGate.clearance(run)` */
  clearance: ClearanceFeatures
  /** the opaque keys of questions the person already answered yes in this run: runtime/ask-gate.ts `RunAsk.remembered` */
  remembered: string[]
  /** WIRE1: the run (= the guard task) the question belongs to. Never sent as a fact; a remote client routes the call to that task's connection with it. Absent = no task. */
  taskId?: string
}

/** A decision of the question model: `ask` or `pass` + the closed reason + the key a yes is remembered under. Same shape as today's `AskDecision`. */
export type AskOutcome = AskDecision

/** What the person did with a question (runtime/dispatcher.ts, after the approval answer). */
export type AnswerChoice = 'allow_once' | 'allow_task' | 'always_site' | 'deny' | 'deny_note' | 'edit' | 'never_element' | 'ask_element'

/** The person's answer to a question, as typed facts. Nothing typed by the person, no address. */
export interface AnswerNote {
  /** the button the person pressed: runtime/approvals.ts choice */
  choice: AnswerChoice
  /** the step's class: `verdict.actionClass` of the dispatcher (an ActionClass name) */
  actionClass: string
  /** the question family of the ask model: `AskFacts.family` (a class name, `edit`, `search`, `connector:<kind>` or `request`) */
  family: string
  /** the reason template id of the question (`why.default.<class>` ...): `askWhyTpl` of the dispatcher */
  reason: string
  /** the opaque remembered-yes key, if the question had one: `AskDecision.key` */
  askKey?: string
  /** WIRE1: the run (= the guard task) the answer belongs to (routing only, never sent as a fact). Absent = no task. */
  taskId?: string
}

/** What the guard says about an answer: may it be learned, what to remember. The record itself (shape hash, path hash) stays on the device. */
export interface LearnOutcome {
  /** may a yes to this question ever become a learned record (class never-list, learnable family, Acira's own default reason): runtime/learned-answers.ts `learnableDecision` */
  learnable: boolean
  /** the key to remember for this run when the choice was a yes (echo of `AnswerNote.askKey`); undefined = remember nothing */
  remember?: string
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Group 2 (moved in SEAM2): the data-leaving decision of an ordinary step, the doubt of an ordinary step, the held requests of an ordinary step,
// the cross-site effects of a click, the page's own traffic while typing. Every record below is enums / booleans / counts / registrable sites.
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** rule 3 of the egress decision: the closed list of hard refusals of a destination (quarantine/ordinary.ts `OrdinaryFacts.hardRefused` + the dispatcher's 'state_change'). */
export type EgressHard = 'ip' | 'shortener' | 'punycode' | 'scheme' | 'download' | 'state_change'

/**
 * One data-leaving question of an ordinary step: quarantine/egress-decision.ts `EgressInput` with `hard` closed.
 * Sources (runtime/dispatcher.ts `ordinaryEgress`): `secretCarried` (ordinaryFactsOf), `hard` (OrdinaryFacts.hardRefused or the device's state-changing verb test of the address),
 * `named` (device: the person's words / plan card / a named flow), `destSite` (registrable site), `carried` (device: provenance class of what leaves), `holdsPrivate` + `privateSites` (run.privacy),
 * `linkCapped` / `ownCapped` (device counters compared with the caps).
 */
export interface EgressFeatures {
  secretCarried: boolean
  /** EFF-U5 (D5): the key-shaped value of the address came, unchanged, from a link of the page's own document that the agent clicked (sent only when true; quarantine/egress-facts.ts keyIsPageOwn) */
  addrSecretPageLink?: boolean
  /** EFF-U5: registrable site of the page clicked on, compared by the rule with `destSite` (sent only with the fact above) */
  pageSite?: string
  riskClaim?: boolean
  hard: EgressHard | null
  named: boolean
  destSite: string
  carried: CarriedKind
  holdsPrivate: boolean
  privateSites: readonly string[]
  linkCapped?: boolean
  ownCapped?: boolean
}

/** The doubt of an ordinary step: quarantine/ordinary.ts `DoubtInput` (already content-free: reason / class codes, DFacts booleans and counts, closed triggers, typed OrdinaryFacts, investigator claim counts, address booleans). */
export type DoubtFeatures = DoubtInput
/** The held requests of an ordinary step: quarantine/ordinary.ts `HeldDoubtInput` (rule ids, typed egress counters of the trial, booleans; never a body or an address). */
export type HeldDoubtFeatures = HeldDoubtInput

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Groups not moved yet (interfaces fixed now so later units only fill them in). Content-free by construction.
// ---------------------------------------------------------------------------------------------------------------------------------------------

export type Verdict3 = 'allow' | 'ask' | 'block'

/** Facts of one step, collected on the device (contracts.ts `ActionFacts`, policy/classify.ts `Classification`, quarantine `DFacts`), reduced to enums / booleans / counts / sites. Group 6 of the plan. */
export interface StepFeatures {
  /** tool kind of the step: `ActionFacts.kind` */
  kind: string
  /** read | write | ...: `ActionFacts.effect` */
  effect: string
  /** the class the classifier gave: `Classification.actionClass` */
  actionClass: string
  /** the tier of the class: `Classification.tier` */
  tier: number
  /** registrable site acted on (never the full address): runtime/dispatcher.ts `actedSiteOf` */
  site: string
  /** registrable site the step sends / goes to ('' = own site): `etldPlusOne(destinationUrl)` */
  destSite?: string
  /** the classifier's boolean flags (executable, highStakes, crossOriginForm, keyChord, checkoutStep, otpEntry, cartAdd, secretValue, ...): `Classification.flags` */
  flags: Record<string, boolean>
  /** run flags: posture, cardApplied, integrity.any(), influenced, holdsPrivate: runtime/run.ts */
  run: { posture: string; cardApplied: boolean; marked: boolean; influenced: boolean; holdsPrivate: boolean }
  /** counts / booleans of the quarantine facts (tripwire_hits, hidden_text_hits, is_new_origin, taint_hit, ...): quarantine/facts `DFacts` without the five content fields */
  dfacts: Record<string, boolean | number | string>
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Group 6 (moved in SEAM3): the step decision (policy/evaluator.ts lattice + policy/engine.ts composition + sensitive pack + managed floor).
// The device (policy/evaluator.ts `oneRecordOf`, policy/engine.ts `stepRecord`) reads the facts, the page addresses, the typed values and the
// person's words ONCE and writes the booleans / classes below; the client (policy/step-decide.ts) decides from the record alone.
// ---------------------------------------------------------------------------------------------------------------------------------------------

/**
 * One rule of the person's (saved, layer user) or of the task (layer task) as a TYPED row: what the lattice reads of a rule. Never the site
 * pattern, the path, the element matcher or the tool name (those are matched on the device: see `OneRecord.b`). Ids stay until group 9.
 */
export interface StepRule {
  id: string
  layer: 'user' | 'task' | string
  /** who made it: contracts.ts `Rule.source` (user | from_approval | model_tighten ...) */
  source?: string
  decision: 'allow' | 'ask' | 'block'
  scope: 'general' | 'website' | 'element' | string
  /** an ActionClass name or '*' */
  actionClass: string
  hasTool: boolean
  hasOrigin: boolean
  /** website scope with an origin without '*' (an exact site): specificity */
  exactOrigin: boolean
  hasPath: boolean
  hasAllowOnly: boolean
  hasElement: boolean
  /** the person's own spending cap on the rule (their number, minor units) */
  amountCapMinor?: number
  /** GUARD RULES2: the currency of that limit (ISO code): a limit is compared only with a total in the same currency */
  amountCurrency?: string
  /** GUARD RULES2: the task's own spending cap, made from the person's typed limit: it only ever asks, for the whole task */
  taskCap?: true
  readOnly: boolean
  /** GUARD FIX20 B1: a task rule of the model's own proposal applied without a card the person saw (contracts.ts `Rule.autoApplied`): its Block is a locked question */
  autoApplied?: true
  /** profile binding, computed on the device against the run's home and the tab's profile (no profile ids leave) */
  pAny: boolean
  pHome: boolean
  pTab: boolean
  /** task rule of this run (runId absent or equal): device */
  runOk: boolean
  /** timestamps of the rule (unix ms): grant end, last use, saved at */
  expiresAt?: number
  lastTriggeredAt?: number
  createdAt?: number
}

/** The display facts of a card (counts, kinds, sites). A text value (a recipient, a verb) is replaced by an opaque token `@d<n>` the device fills in after the decision. */
export type StepCardFacts = Record<string, string | number | boolean>

/** A tripped company floor / breaker hit (policy/managed-floor.ts `FloorHit`), computed on the device from the company policy it holds. */
export interface StepFloorHit { decision: 'ask' | 'block'; ruleId: string; reasonTpl: string }

/** One evaluation of the lattice (today's `evaluateOne`) for ONE class: the class, the device's booleans, and the per-rule bindings. */
export interface OneRecord {
  cls: {
    actionClass: string
    tier: number
    otpEntry: boolean
    keyChord: boolean
    executable: boolean
    humanCheck: boolean
    chatNewline: boolean
    chordBreak: boolean
    optIn: boolean
    cartAdd: boolean
    /** the classification came from a generated document (`why` file_write.*) */
    whyFileWrite: boolean
    /** a download whose file type is unknown at the click (`why` lexicon.download / link.download_attr / download.*) */
    whyDownloadUnknown: boolean
    /** inputs of the wording key only (policy/p2.ts p2Why): enums and presence */
    assistant: boolean
    assent?: string
    permanent: boolean
    bulk: boolean
    deviceCode: boolean
    dataReason?: string
  }
  /** the card's display facts (policy/p2.ts p2CardFacts), text values tokenised */
  cardFacts?: StepCardFacts
  /** posture after the company ceiling (policy/managed-floor.ts clampInput, on the device) */
  posture: string
  /** the tab's profile is not the run's home */
  crossProfile: boolean
  /** the grant ceiling for this class (only when crossProfile and the class needs a grant): grant store answer */
  grant?: { ok: boolean; reason?: string }
  /** the control's own label names a high-impact change / a state change (labels read on the device) */
  highImpact: boolean
  changesState: boolean
  /** a one-time code the person gave in their own words / a non-web address the person typed */
  otpFromPerson: boolean
  schemeNamed: boolean
  /** an upload of a path the person did not pick or name (or no path) */
  uploadNotPicked: boolean
  /** an advertisement control the person's words do not ask for (write, no connector) */
  adFloor: boolean
  /** P2 floors: cleartext public page; a government id / bank account typed there */
  connector: boolean
  cleartext: boolean
  cleartextIdentifier: boolean
  /** HTTP3: on that page, the step is or may be a form submit (any method) */
  cleartextForm?: boolean
  /** PARITY3: the step is or may be a form submit of any method (a Block in the read-only posture) */
  formSubmit?: boolean
  /** SEARCH1: a site search by the person's own words on one of the run's sites (a read-only run may do it) */
  searchByPerson?: boolean
  /** downloads: a plain file type from a site on the plan; a type that keeps the Ask (archive, unknown) */
  dlPlainOnPlan: boolean
  dlKeepsAsk: boolean
  /** card fill: the top page is a site the person's words point at; a foreign payment frame holds a field */
  cardSiteNamed: boolean
  cardForeignFrame: boolean
  /** GUARD FIX20 decision 2: the person's own words asked for THIS step (a form submit they asked for on a site they named: policy/eval-collect.ts) */
  stepAsked?: true
  /** an optional consent box the person's words asked for */
  optInAsked: boolean
  /** P2 locked questions: device comparisons with the person's words (policy/p2.ts p2Ask) */
  p2: {
    deniedBefore: boolean
    sends: boolean
    hasMessages: boolean
    /** a recipient not from the person: the card's token */
    badRecipient?: string
    sendNotRequested: boolean
    /** the first typed identifier not from the person: its kind */
    identifier?: string
    payee?: { kind: 'page_choice' | 'unknown'; token?: string }
  }
  /** the page is outside the task's scope (not a search engine) */
  outOfScope: boolean
  /** a plan applied; the destination is a verbatim / bare-home one; the destination is not in the plan */
  hasPlan: boolean
  verbatim: boolean
  bareHome: boolean
  destNotInPlan: boolean
  /** the destination is a sensitive site outside scope / plan / sensitive allowances */
  destSensitiveOutside: boolean
  /**
   * FIX5 (item 3): the destination of a page opening (class navigate / nav_new_origin / tab_open) is one of the sites the task REVIEWED: the plan's sites when a plan applied, else the sites the task's scope names
   * (and the ones the person allowed for sensitive pages); where the agent merely went (history) does not count. A content-free boolean the device sets and the server validates (guard/record-schemas.ts);
   * absent (an older device, or any other class) reads as false. Away mode's open-one-page exception reads it.
   */
  destInScope?: boolean
  effectWrite: boolean
  /** the amount of a purchase is known (the amount itself stays on the device) */
  amountKnown: boolean
  /** per-rule bindings, indexed like `StepRecord.rules`: matches for lowering / restricting, element partly matched, read-only on this page, private-network origin, amount over the rule's cap */
  /** `nc` (GUARD RULES2): per rule, the limit cannot be compared with this step's total (another currency, a currency not read, money spent that was never read): such a rule ASKS, it does not block and never covers */
  b: { lower: boolean[]; restrict: boolean[]; partial: boolean[]; ro: boolean[]; pn: boolean[]; over: boolean[]; nc?: boolean[] }
}

/** today's `evaluateClassified`: one class, its company hits, and the second judgement as `cart_add` for a basket click */
export interface EvalRecord {
  /** the class this evaluation was asked for (before the person's words reclassify it): the ended-grant check and the explain row read it */
  inClass: string
  one: OneRecord
  managed: { floor?: StepFloorHit; limit?: StepFloorHit; mask?: StepFloorHit }
  cart?: { one: OneRecord; managed: { floor?: StepFloorHit; limit?: StepFloorHit; mask?: StepFloorHit } }
}

/**
 * The content-free record of ONE step decision (today's `PolicyEngine.evaluate` / `evaluateAs`).
 * `rules`: every saved rule (in the store's order) then the run's task rules; `saved` / `task`: their indices (the exact lists today's code passes).
 */
export interface StepRecord {
  v: 1
  /** 'step' = evaluate (renewal, ended grants, batch entries, taint wording); 'as' = evaluateAs (the row of another class, live rules only) */
  mode: 'step' | 'as'
  now: number
  rules: StepRule[]
  saved: number[]
  task: number[]
  main: EvalRecord
  also: EvalRecord[]
  /** the call has a site (ended-grant check) and, per rule, whether the rule's site pattern matches it */
  hasSite: boolean
  siteMatch: boolean[]
  /** text read elsewhere is carried (classification flag): which kind */
  taint?: 'cross_account' | 'cross_site'
  /** ActionFacts.kind / effect (the sensitive pack reads them) */
  kind: string
  effectWrite: boolean
  /** the sensitive-site category of the page acted on, unless the person relaxed it (the category list stays on the device; CUT10: a closed name, the server applies the pack from it) */
  sensitive?: SensitiveCategory
  /** CUT10 (row 10): the steps this action is (closed names) and the steps the task already did on the same account; present only when both exist (nothing can trip otherwise). The step decision answers with the pairs. */
  seq?: SeqRecord
  /** GUARD CUT9: the step reader's reading behind the class (mode 'step' only): content-free wire form of StructuralFacts + TagBag (policy/tags/step-tags.ts); the server answers its class (`tagClass`) */
  tags?: import('../policy/tags/step-tags').StepTagsWire
  /** GUARD U11: the step's CLASS-FREE facts (policy/tags/step-facts.ts): with `tags`, the server computes the class and puts `main` / `also` / `taint` / `seq` together itself (policy/tags/record-compose.ts) */
  fr?: import('../policy/tags/step-facts').StepFacts
}

/** The effective-rules view of one site (today's `explainSite`): one EvalRecord per listed class over the saved rules. */
export interface ExplainRecord {
  v: 1
  rules: StepRule[]
  saved: number[]
  rows: EvalRecord[]
  sensitive?: SensitiveCategory
}

/** The verdict of a step: today's contracts.ts `Verdict` + the coarse class. */
export type StepVerdict = import('../contracts').Verdict & { seq?: SeqHit[] /* CUT10 (row 10): the dangerous pairs this step completes (closed names), asked on the device */; reason_class?: string; reasonCodes?: import('./reason-codes').ReasonCode[] /* FIX4: one closed code per rule id (guard/reason-codes.ts) */; tagClass?: import('../contracts').ActionClass /* GUARD CUT9: the step reader's class of `StepRecord.tags` (shadow) */; stepCls?: import('../policy/tags/rules-types').Classification /* GUARD U11: the step reader's whole classification of `StepRecord.tags` (references in place of the device's strings: policy/tags/cls-wire.ts) */ }

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Group 3 (moved in SEAM2): the quarantine engine's decision and the triggers. Records built on the device by quarantine/case-record.ts.
// ---------------------------------------------------------------------------------------------------------------------------------------------

/**
 * One quarantine engine decision (quarantine/engine.ts `decide`): quarantine/case-record.ts `CaseRecord`.
 * `view`: the fact view (DFacts without recipient addresses, page-extras text, hidden-field name, account hash, target fingerprint, amount; merged facts with the
 * investigators' amount removed; the view's precomputed x-facts + `x.bound.<n>` = conditions of the person's rules on those fields, evaluated on the device);
 * `personRules`: the person's / task's fact rules (typed rows; Acira's own rules are the client's); `budget`: the run's auto-clear counters + limits; `origin`: the page origin.
 */
export type CaseFeatures = CaseRecord
/** The engine's result (outcome, locked, template, closed reason, rule ids for now: section 9 of the plan removes them). */
export type CaseOutcome = EngineResult & { /** CUT8: the server's merged summary (guard/merged-summary.ts), validated by caseVia; absent = the device's strict view stays */ merged?: import('./merged-summary').MergedSummary; /** CUT8 (item 3): a B4-only block that becomes the floor question (quarantine/intent-only.ts, decided with the case) */ intentOnly?: true }
/** The trigger computation (quarantine/triggers.ts `computeTriggers`): quarantine/case-record.ts `TriggerRecord` (step kind / effect, booleans, DFacts reduced). */
export type TriggerFeatures = TriggerRecord
/**
 * GUARD U12: the triggers answer of a record that carries `pc` / `sp` (quarantine/page-choice.ts): the triggers, plus closed kinds only (which page-choice question applies, whether the plan card covers
 * the Send). A record without them is answered with the plain list, as before.
 */
export type TriggersAnswer = { t: Trigger[] } & import('../quarantine/page-choice').TriggerExtras
export type TriggersOut = Trigger[] | TriggersAnswer

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Group 4 (moved in SEAM2): the NUMBERS of the effect limits and of the quarantine auto-clear allowance ride in the permit. The counters, the
// key computation (runtime/effect-limits.ts limitKeyOf) and the compare stay on the device and stay synchronous (two workers never both slip).
// ---------------------------------------------------------------------------------------------------------------------------------------------
export interface PermitLimits {
  /** "more than" these in one task asks once: runtime/effect-limits.ts EFFECT_LIMITS */
  send: number
  buy: number
  add: number
  /** the same submit again within this window is a double submit: runtime/effect-limits.ts DUPLICATE_WINDOW_MS */
  duplicateWindowMs: number
  /** quarantine auto-clear allowance per run: quarantine/budget.ts DEFAULT_BUDGET */
  autoClear: { t3PerRun: number; otherPerRun: number; perHour?: number }
}

/**
 * SEAM5 group 7: ONE held page request that waits today anyway (runtime/trial-shell.ts `resolveSentinel`, the shell's held branch): what is left after the SYNCHRONOUS judge (which decides every
 * request at once from the delivered tables: `SignedTables.factRules`, `clickEffect`) and after the device's own drops (the judge's block, the person's rule against a late submit: never sent here).
 * Content-free: no address, no host, no method, no body, no rule id; the device keeps all of them and applies the answer to the request it holds.
 */
export interface RequestRecord {
  v: 1
  /** the only point that waits today: a held request (the other request points stay table-driven and synchronous) */
  point: 'held'
  /** the hold is the late effect of the agent's own input (the sentinel reason `effect_late`), not a request of the page */
  late: boolean
  /** the click-effect table (R1) held it as a cross-site effect of the agent's step */
  clickHeld: boolean
  /** what the synchronous classifier saw of it (runtime/trial-shell.ts `heldFacts`); absent = nothing was recorded for this request */
  facts?: { pageInit: boolean; bodyless: boolean; clean: boolean; data: boolean }
  /** routing only (never a fact): the run the request belongs to */
  taskId?: string
}
/** Group 7: the record of a request decision (SEAM5: the held branch only). */
export type RequestFeatures = RequestRecord

/** The permit: what the person's words, plan card and rules allow for this task, as a signed short-lived blob (group 5). */
export interface Permit {
  permitId: string
  /** unix ms */
  issuedAt: number
  /** unix ms */
  expiresAt: number
  /** SEAM2 group 4: the limit numbers (the device counts and compares synchronously) */
  limits: PermitLimits
  /** registrable site -> level the task clears: runtime/ask-gate.ts clearance (group 5: not filled yet) */
  sites?: Array<[string, ClearLevel]>
  /** site|* -> class -> verdict (+ locked): the effective grid of the plan's kinds of action (policy/card.ts `effectiveFor`); SEAM4: filled for a task permit */
  grid?: Record<string, Record<string, { verdict: Verdict3; locked: boolean }>>
  /** SEAM4: the cross-site flows the person's words name (the question model's clearance) */
  flows?: Array<Clearance['flows'][number]>
  /** SEAM4: what the person's words and rules make of THIS task (card or not, plan, pairs the request names outright, plan-card rows). Absent on a limits-only permit. */
  task?: TaskPermit
  /** FIX4 (CUT3.md 1): the sites an editor's own save may go to (the server decides it with the permit; at most 32; read only through guard/editor-saves.ts `validEditorSaves`). Absent = none. */
  editorSaves?: ReadonlyArray<{ origin: string; flow: 'grid' | 'doc' }>
  /** SEAM4: TYPED marker of the strictest permit (no answer / invalid answer / too slow): no site cleared, no flow, every row Ask, no clearance, the card is shown. Set by the wrapper only; nothing later may clear it. */
  failed?: true
  /** the signature over the blob (opaque) */
  signature: string
}

// ---- group 5 (SEAM4): the task permit ----------------------------------------------------------------------------------------------------
/** The grid the plan card's rows are chosen from: today's `effectiveFor` for each kind of action a plan row can name, at the task's first sites and at "everywhere", as evaluator records of the synthetic card input. */
export interface GridRecord {
  rules: StepRule[]
  user: number[]
  task: number[]
  /** `site` = position in `TaskRecord.sites`; -1 = every site */
  cells: Array<{ site: number; actionClass: string; er: EvalRecord }>
}

/**
 * The person's words, read on the device, as typed facts (SEAM4, group 5): no sentence, no quoted content, no address path, no typed value. `sites` are registrable names; the answer refers to a site by its
 * position in this list (the device keeps the origins). The device reads the lexicons; the decisions (card or not, plan, pairs, clearance, grid, rows) are the client's.
 */
export interface TaskRecord {
  v: 1
  kind: 'chat' | 'read' | 'act'
  confidence: 'high' | 'medium' | 'low'
  sites: string[]
  actionClasses: string[]
  /** the person pressed the card light for this message */
  forced: boolean
  /** the words limit WHERE the task may go ("only on X") */
  onlyOn: boolean
  requested: RequestedFacts
  asked: AskedFlags
  clearance: ClearanceFacts
  grid: GridRecord
  /** kinds of action the person's own limits (task rules that ask or block) already cover */
  limited: string[]
}

export interface TaskPermit {
  /** the engine raises the task card before the first step */
  wantsCard: boolean
  /** the pairs (position in `TaskRecord.sites`, kinds) the request names outright: those rows start as "You asked: Allow" */
  requested?: RequestedPairs
  /** the plan of the task (`where.sites` = the record's site names in order) */
  plan?: TaskPlan
  /** what the card does with each row of the plan (policy/task-decide.ts `planRowChoices`) */
  rows: PlanRowChoice[]
  /** the card's unlocked default rows start as Allow for this task (the person said "don't ask me" and not "ask me first") */
  noAsk: boolean
}

export interface PermitRequest {
  /** kind of the task: policy/intent.ts `TaskIntent.kind` */
  intentKind: 'chat' | 'read' | 'act'
  /** posture: contracts.ts `Posture` */
  posture: string
  /** who runs the task: the person's agent, an outside agent (MCP) or a schedule */
  principal?: 'agent' | 'mcp' | 'schedule'
  /** SEAM4: the person's words as typed facts. Absent = a limits-only permit (the numbers the synchronous counters read). */
  task?: TaskRecord
}

export interface StepOutcome {
  verdict: Verdict3
  /** the person may not lower it: contracts.ts `Verdict.locked` */
  locked: boolean
  /** closed coarse reason (floor | person_rule | task_rule | plan | sensitive_site | managed | limit | careful | flow | account | unknown_action | risk_check | already_done | cannot_check) */
  reasonClass: string
  /** the card wording key (`why.*`): contracts.ts `Verdict.reasonTpl` */
  reasonTpl: string
}

export type Needs = { need: 'evidence' } | { need: 'sheet'; sheetId: string } | undefined
/**
 * A held request's decision. For `point: 'held'` the client may say `drop` (not sent: decided by its facts, no card) or `ask` / `hold` (it stays held and the person is asked); `pass` is never a
 * valid answer there (only the person releases a held request). `failed` is the device's TYPED marker of its own fail-closed value (SEAM5: like FIX1's case marker): nothing may lift it.
 */
export interface RequestOutcome { action: 'hold' | 'pass' | 'drop' | 'ask'; reasonClass: string; ttlMs: number; failed?: 'error' | 'timeout' | 'invalid' }
/** SEAM3: one row per listed class (ids and wording key kept until group 9; `layer` = floor | default | saved | sensitive | read_only) */
export interface SiteGrid { rows: Array<{ actionClass: string; verdict: Verdict3; locked: boolean; ruleIds: string[]; reasonTpl: string; layer: 'floor' | 'default' | 'saved' | 'sensitive' | 'read_only' }> }
/** Signed, versioned lists the device needs offline (hard floors, never-learn classes, sensitive-site categories). */
export interface SignedTables {
  version: string
  signature: string
  floorClasses: string[]
  neverLearn: string[]
  /** SEAM2: the R1 click-effect table the SYNCHRONOUS page-request sentinel (runtime/trial-shell.ts) decides with locally (it cannot await a call per request) */
  clickEffect: ClickEffectTable
  /**
   * SEAM5 group 7: Acira's own quarantine fact rules (quarantine/default-rules.ts rows, as DATA) the SYNCHRONOUS judges decide with (quarantine/gate.ts `prepass`, `judgeTrial`, `judgeEgress`: they
   * cannot await a call per request). Absent = the built-in rows. Bounded (guard/table-bounds.ts `validateFactRules`): every built-in row is kept with the same conditions and an equal or stricter
   * decision; a new row may only ask or block. So a delivered table may tighten, never loosen.
   */
  factRules?: readonly FactRuleRow[]
}
/** One of Acira's own quarantine fact rules as data (quarantine/fact-rules.ts `StoredFactRule`: id, layer, conditions on the closed fact paths, decision, template). */
export type FactRuleRow = import('../quarantine/fact-rules').StoredFactRule

/** What stays on the device and produces the content-free features (classify, taint, DFacts, normalizeTrial). Not implemented in SEAM1: shape only. */
export interface Collectors {
  step(facts: unknown, run: unknown): StepFeatures
  case(facts: unknown, run: unknown, level: 1 | 2): CaseFeatures
  request(rec: unknown, run: unknown): RequestFeatures | 'pass'
}

/** Set membership only: does the permit already cover this step (no rule evaluation here). Not implemented in SEAM1: shape only. */
export interface PermitChecker {
  covers(p: Permit, f: StepFeatures, now: number): boolean
}

/** "Facts in, verdict out". A local implementation runs today's pure functions; a remote one asks Acira's servers. */
export interface DecisionClient {
  // ---- group 1 (moved) ----
  /** The question model: is this Ask justified? (policy/ask-model.ts `decideAsk`) */
  ask(i: AskInput): Promise<AskOutcome>
  /** The person answered a question: may it be learned, what to remember (runtime/learned-answers.ts decision parts). */
  answered(i: AnswerNote): Promise<LearnOutcome>
  // ---- group 2 (moved in SEAM2) ----
  /** data leaving on an ordinary step (quarantine/egress-decision.ts `decideEgress`) */
  egress(i: EgressFeatures): Promise<EgressDecision>
  /** the engine's own doubt on an ordinary step (quarantine/ordinary.ts `decideDoubt`); keep = the card stays */
  doubt(i: DoubtFeatures): Promise<DoubtDecision>
  /** the held requests of an ordinary step (quarantine/ordinary.ts `decideHeldDoubt`) */
  heldDoubt(i: HeldDoubtFeatures): Promise<DoubtDecision>
  /** a cross-site effect of a click (quarantine/click-effects.ts R1 table); the synchronous sentinel uses `tables().clickEffect` instead */
  clickEffect(i: ClickEffectFeatures): Promise<ClickEffectDecision>
  /** the page's own traffic while text is typed (quarantine/typing-traffic.ts) */
  typingTraffic(i: TypingTrafficFeatures): Promise<TypingTrafficResult>
  /** the signed tables of the synchronous paths (SEAM2: the click-effect table) */
  tables(): Promise<SignedTables>
  // ---- group 3 (moved in SEAM2) ----
  /** one quarantine engine decision on the content-free case record (quarantine/engine.ts `decide`) */
  decideCase(i: CaseFeatures): Promise<CaseOutcome>
  /** the quarantine triggers of a step (quarantine/triggers.ts `computeTriggers`) */
  triggers(i: TriggerFeatures): Promise<TriggersOut>
  // ---- group 4 (moved in SEAM2): `permit` carries the limit numbers ----
  permit(i: PermitRequest): Promise<Permit>
  // ---- group 6 (moved in SEAM3) ----
  /** one step decision on the content-free step record (policy/step-decide.ts; today's PolicyEngine.evaluate / evaluateAs) */
  step(i: StepRecord): Promise<StepVerdict>
  /** the effective rules of a site (today's PolicyEngine.explainSite rows) */
  explain(i: ExplainRecord): Promise<SiteGrid>
  // ---- group 7 (moved in SEAM5): a HELD page request (the synchronous request paths decide from `tables()`) ----
  /** quarantine/held-request.ts `decideHeldRequest`; the permit argument is kept for a later per-site verdict cache and is not read today */
  request(i: RequestFeatures, p?: Permit): Promise<RequestOutcome>
  // ---- FIX4 (item 4): the "make this a rule" preview ----
  /** quarantine/backtest.ts `backtestRule` on content-free records: a candidate rule replayed over the person's recent cases (what would it have cleared, what stays blocked) */
  backtest(i: BacktestRecord): Promise<BacktestResult>
}

/**
 * FIX4 (item 4): one recent case, content-free (the typed fact view the engine decides on: guard/backtest-record.ts builds it from a stored case; the five dirty fields and the amount never leave, a condition
 * of the candidate on one of them travels as the bound boolean `x.bound.<n>`, exactly like a case record's person rules).
 */
export interface BacktestCaseRecord {
  id: string
  /** when the case was decided (ms): the list shows it, the newest are the ones asked about */
  at: number
  /** what the engine decided then: an allow stays an allow, a block the rule matches is counted as "stays blocked" */
  verdict: 'allow' | 'block' | 'ask_user'
  /** the page's origin (scheme + host): the list shows its host */
  origin?: string
  view: FactView
}
/** FIX4 (item 4): the candidate rule (its dirty conditions bound) and the last 50 cases with stored facts (collected newest first) */
export interface BacktestRecord {
  candidate: StoredFactRule
  cases: BacktestCaseRecord[]
}
export type { BacktestResult }
