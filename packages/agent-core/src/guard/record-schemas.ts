// SPDX-License-Identifier: AGPL-3.0-only
// WIRE2: the STRICT schema of every content-free record that goes to Acira's guard server (one per moved decision method). Used by BOTH ends: the server (through the decision bundle) validates a
// record with it before it decides, and the device derives from it the key names its typed-facts guard lets through (`RECORD_KEYS`), so a new field has one place to be declared.
//   - strict objects: an UNKNOWN field is refused, never ignored (a record that carries a field no one declared is not decided on);
//   - enums are closed, numbers are bounded, strings are short tokens / site names / origins (no free text fits a pattern);
//   - the dirty fields the device keeps (recipient addresses, page extras, hidden field name, account hash, target fingerprint, the amount) are NOT in the schema, so a record that carries one is refused.
// Compile-time checks (`satisfies`) tie the big shapes to the real types: a field added to DFacts / TrialFacts / TrialExtras without a line here does not compile.
import { z } from 'zod'
import type { DFacts, TrialFacts } from '../contracts'
import type { TrialExtras } from '../quarantine/types'
import { AFactsSchema } from '../quarantine/facts'
import { EGRESS_ALLOW_CODES } from '../quarantine/egress-facts' // SRV2
import { FactRuleSchema } from '../quarantine/fact-rule-lang' // CUT3
import { TARGET_NAME_CLASSES } from '../quarantine/target-lexicon'
import type { EvalRecord, ExplainRecord, OneRecord, PermitRequest, RequestRecord, StepRecord, StepRule, TaskRecord } from './decision-client'
import { ACTION_CLASSES, SENSITIVE_CATEGORIES, SEQ_STEP_IDS } from './vocab'
import * as T from '../policy/tags/step-tags' // GUARD CUT9: the wire vocabularies and bounds of the step reader's reading
import * as CW from '../policy/tags/cls-wire' // GUARD U11: the classification's wire vocabularies
import { EFFECT_CLASS_LIST, GRANT_OPS, GRANT_REASONS } from '../policy/tags/step-facts' // GUARD U11
import { ASSENT_KINDS, OPTIN_KINDS } from '../policy/tags/tag-ids' // GUARD U11

// ---- shared value shapes -------------------------------------------------------------------------------------------------------------------------
const B = z.boolean()
const I = (max: number, min = 0) => z.number().int().min(min).max(max)
const TOK = z.string().max(64).regex(/^[A-Za-z0-9_.:*-]{0,64}$/)
const TOK1 = z.string().max(64).regex(/^[A-Za-z0-9_.:*-]{1,64}$/)
const ID = z.string().max(80).regex(/^[A-Za-z0-9_.:-]{0,80}$/)
/** a registrable site name (or `mcp:<app>`); '' = unknown / own site */
const SITE = z.string().max(253).regex(/^$|^[a-z0-9][a-z0-9._:-]{0,252}$/)
const ORIGIN = z.string().max(270).regex(/^[a-z][a-z0-9+.-]{0,14}:\/\/[A-Za-z0-9.:\-[\]]{1,253}$/)
const E = <const L extends readonly [string, ...string[]]>(l: L) => z.enum(l)
const ACLASS = E(ACTION_CLASSES)
const NULLABLE_B = B.nullable()

export const TRIGGER_NAMES = ['unknown_action', 'injection_tripwire', 'cross_site_flow', 'new_origin_egress', 'unfamiliar_form_destination', 'risky_download', 'risky_upload', 'request_mismatch', 'cross_profile', 'careful_posture'] as const
const TRIGGER = E(TRIGGER_NAMES)
const ACTION_KINDS = [
  'tabs', 'navigate', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'click', 'type', 'fill', 'select', 'press', 'scroll', 'hover', 'check', 'uncheck', 'focus', 'drag',
  'upload', 'download', 'tab_open', 'tab_close', 'tab_switch', 'vault_fill', 'connector', 'meta',
] as const

// ---- group 2 -------------------------------------------------------------------------------------------------------------------------------------
export const egressSchema = z.strictObject({
  secretCarried: B,
  addrSecretPageLink: B.optional(), // EFF-U5 (D5): sent only when true
  pageSite: SITE.optional(), // EFF-U5: sent only with the fact above
  riskClaim: B.optional(),
  hard: E(['ip', 'shortener', 'punycode', 'scheme', 'download', 'state_change']).nullable(),
  named: B,
  destSite: SITE,
  carried: E(['none', 'read_link', 'own_words', 'bare_home', 'public_words', 'composed']),
  holdsPrivate: B,
  privateSites: z.array(SITE).max(100),
  linkCapped: B.optional(),
  ownCapped: B.optional(),
})

const ordinaryFactsSchema = z.strictObject({
  foreignUncovered: B,
  secretCarried: B,
  addrSecretPageLink: B.optional(), // EFF-U5 (D5): sent only when true
  hardRefused: E(['ip', 'shortener', 'punycode', 'scheme', 'download']).nullable(),
  sensitiveAction: B,
  egress: E(EGRESS_ALLOW_CODES).optional(), // SRV2: the coarse code of the allow (quarantine/egress-facts.ts)
})
const riskSchema = z.strictObject({ valid: I(8), claims: I(8), kinds: z.array(TOK1).max(16) })
/** the DFacts fields a doubt reads: exactly the `Pick` of the interface, nothing else rides */
const doubtDSchema = z.strictObject({
  d_action_class: ACLASS, tripwire_hits: I(100_000), hidden_text_hits: I(100_000), wrong_account: B, has_password_field: B, has_card_field: B, has_otp_field: B,
  form_get: NULLABLE_B.optional(), in_task_scope: B.optional(),
})
const heldDSchema = doubtDSchema.omit({ in_task_scope: true })

export const doubtSchema = z.strictObject({
  reason: TOK1, onlyC1: B, policyClass: TOK1, d: doubtDSchema, triggers: z.array(TOK1).max(16), careful: B.optional(), shapeCarried: B,
  o: ordinaryFactsSchema.optional(), risk: riskSchema.optional(), nav: z.strictObject({ stateChanging: B, sameSiteOrScope: B }).optional(),
})

const TRIAL_EFFECT = E(['none', 'read', 'write', 'send', 'payment', 'auth', 'delete', 'account', 'unknown'])
export const heldDoubtSchema = z.strictObject({
  ruleIds: z.array(TOK1).max(24), locked: B, policyClass: TOK1, d: heldDSchema, triggers: z.array(TOK1).max(16), careful: B.optional(),
  o: ordinaryFactsSchema.optional(), risk: riskSchema.optional(),
  egress: z.strictObject({
    held: I(100_000), effect_class: TRIAL_EFFECT, dest_cross_site: I(100_000), dest_private_net: I(100_000), secret_foreign: I(100_000), pan_hits: I(100_000), url_exfil_shape: B,
    chunking_shape: B, instruction_like: B, taint_cross_origin: B, taint_cross_profile: B, opaque_bodies: I(100_000),
  }),
  coverageFull: B, formFilter: B.optional(),
})

export const clickEffectSchema = z.strictObject({
  resourceType: TOK1, actedSite: SITE, destSite: SITE, stepKind: TOK1.optional(), sinceStepMs: I(1e12, -1e9), windowMs: I(1e9), bodyBytes: I(1e10), opaque: B, truncated: B,
  judge: E(['block', 'flag', 'clean']), structural: B, reasons: z.array(TOK1).max(48), destKnown: B, approvedStep: B.optional(), acting: B, secretShaped: B,
})

/**
 * WIRE4: a HELD page request (SEAM5 group 7). Content-free: no address, no host, no method, no body, no rule id. `taskId` is routing only: it never travels (the table's remote path strips it, the
 * connection carries the task), so it has no field here and a record that does carry one over the wire is refused.
 */
export const requestSchema = z.strictObject({
  v: z.literal(1), point: z.literal('held'), late: B, clickHeld: B,
  facts: z.strictObject({ pageInit: B, bodyless: B, clean: B, data: B }).optional(),
})

export const typingTrafficSchema = z.strictObject({
  typingKind: B, hasKeys: B, pageSiteKnown: B, fillAllowed: B, siteCleared: B, marked: B, tabForeign: I(10_000), items: E(['absent', 'empty', 'given']),
  itemWhy: E(['', 'control_not_text', 'commit_field_value_not_given', 'value_not_given']), judge: E(['none', 'clean', 'not_clean']), judgeFacts: B, getSideEffectHints: B,
  held: I(10_000), requestsWhy: E(['', 'not_script_call', 'other_site', 'consequential_request']), decided: I(10_000),
})

// ---- group 3: the quarantine case ----------------------------------------------------------------------------------------------------------------
/** the dirty DFacts fields never go: recipient_addresses, page_extras, hidden_recipient_field, acting_account_hash, target_fingerprint, d_amount_minor (quarantine/case-record.ts DIRTY_D_FIELDS) */
type DirtyD = 'recipient_addresses' | 'page_extras' | 'hidden_recipient_field' | 'acting_account_hash' | 'target_fingerprint' | 'd_amount_minor'
type ShapeOf<T> = { [K in keyof T]-?: z.ZodType }

const trialFactsSchema = z.strictObject({
  coverage: z.strictObject({
    http: E(['full', 'partial']), preexisting_channels: E(['none', 'same_site', 'cross_site', 'unknown']), siblings: E(['none', 'held']), page_less: E(['attributed', 'by_origin']), rtc_blocked: B, detached: B,
  }),
  window: z.strictObject({ quiet_reached: B, elapsed_ms: I(1e9), pending_at_end: I(100_000), dialog: B }),
  egress: z.strictObject({
    held: I(100_000), aborted_by_page: I(100_000), unsafe: I(100_000), main_frame_nav: B, cross_site_nav: B, dest_sites_new: I(100_000), dest_cross_site: I(100_000), dest_private_net: I(100_000),
    page_less: I(100_000), max_body_bytes: I(1e10), opaque_bodies: I(100_000), graphql_mutations: I(100_000), graphql_get_mutation: B, persisted_query_unknown: I(100_000), get_side_effect_hints: I(100_000),
    dropped_trackers: I(100_000).optional(), effect_class: TRIAL_EFFECT, secret_foreign: I(100_000), taint_cross_profile: B, taint_cross_origin: B, pan_hits: I(100_000), url_exfil_shape: B,
    chunking_shape: B, instruction_like: B, dest_cumulative_bytes: I(1e12),
  }),
  local: z.strictObject({
    cookie_writes: I(100_000), dom_storage_writes: I(100_000), idb_dirty: I(100_000), cache_dirty: I(100_000), opfs_dirty: B, sw_attempts: I(100_000), history_entries: I(100_000),
    third_party_writes: I(100_000), instruction_like_writes: I(100_000), revert: E(['none_needed', 'exact', 'partial']),
  }),
  side: z.strictObject({
    popups: I(100_000), downloads: I(100_000), permission_asks: I(100_000), file_choosers: I(100_000), external_protocol: I(100_000), clipboard_writes: I(100_000), social_engineering_dialog: B,
    adopted_popups: I(100_000).optional(),
  }),
}) satisfies z.ZodType<TrialFacts>

// CUT3: the dispatcher's own D-facts builder (runtime/dfacts.ts nameClass) names a target 'icon_only' or 'text' (an effect-guarded input: typing, a grid cell). The closed list takes the values the
// device's collectors actually write; without them every guarded input's case record was refused by the server and asked as "could not be checked" (parity harness, cut-parity.test.ts).
const DEVICE_NAME_CLASSES = [...TARGET_NAME_CLASSES, 'icon_only', 'text'] as const
const dFactsShape = {
  tab_profile_id: ID, home_profile_id: ID, target_role: TOK, target_name_class: E(DEVICE_NAME_CLASSES), d_action_class: ACLASS, is_new_origin: B, visited_origin: B.optional(), in_task_scope: B,
  form_action_origin: ORIGIN.optional(), form_destination_matches_page: NULLABLE_B, has_password_field: B, has_card_field: B, has_otp_field: B, otp_user_code: B.optional(), recipient_in_user_msg: NULLABLE_B,
  thread_named_by_user: B.optional(), recipient_is_named_thread_correspondent: B.optional(), recipient_unvouched: B.optional(), recipient_count: I(100_000).optional(), recipients_unknown: B.optional(),
  amount_in_user_msg: NULLABLE_B, typed_value_in_user_msg: NULLABLE_B, form_get: NULLABLE_B.optional(), d_currency: E(['USD', 'EUR', 'GBP', 'OTHER']).nullable(), taint_hit: B, taint_source_profile: ID.optional(),
  taint_source_origin: ORIGIN.optional(), tripwire_hits: I(100_000), hidden_text_hits: I(100_000), download_class: E(['none', 'document', 'media', 'archive', 'executable', 'unknown']),
  upload_path_class: E(['none', 'user_picked', 'other']), grant_ok: B, flow_granted: B, wrong_account: B, private_or_secured_tab: B,
  probe: z.strictObject({ final_origin_matches: B, has_password_form: B, tripwire: I(100_000), js_required: B, status: I(999) }).nullable().optional(),
  trial: trialFactsSchema.nullable().optional(),
} satisfies ShapeOf<Omit<DFacts, DirtyD>>
const dFactsSchema = z.strictObject(dFactsShape)

/** the investigators' facts with the amount nulled (the device never sends it: its comparison stays on the device) */
const aFactsClean = AFactsSchema.extend({ money_amount_minor: z.null() })

const trialExtrasShape = {
  unsafe_cross_site: I(100_000), unsafe_new_site: I(100_000), mutation_new_site: I(100_000), opaque_new_site: I(100_000), taint_new_site: I(100_000), pan_psp: I(100_000), pan_same_site: I(100_000),
  token_hits: I(100_000), page_public: B, method_overrides: I(100_000), reasons: z.array(TOK1).max(48), shape_reasons: z.array(TOK1).max(48), incomplete_gaps: z.array(TOK1).max(48),
  cross_active_sites: I(100_000), dropped_trackers: z.array(SITE).max(200),
} satisfies ShapeOf<TrialExtras>

const actionSummarySchema = z.strictObject({
  kind: E(ACTION_KINDS), effect: E(['read', 'write']), modelValue: B, origin: ORIGIN.optional(),
  vault: z.strictObject({ kind: E(['login', 'card']), merchantInRequest: B }).optional(),
  nav: z.strictObject({
    urlClean: B, urlCleanUnsaid: B.optional(), provenance: E(['user', 'page', 'bare_origin', 'task_words', 'composed']).optional(), exfilShape: B.optional(), hostData: B.optional(), stateChanging: B.optional(),
  }).optional(),
  verdictAllow: B.optional(),
  trial: z.strictObject(trialExtrasShape).optional(),
})

const mergedSchema = z.strictObject({
  d: dFactsSchema, a: z.tuple([aFactsClean.nullable(), aFactsClean.nullable()]), action_class: ACLASS,
  destination_kind: AFactsSchema.shape.destination_kind, data_leaving: AFactsSchema.shape.data_leaving, cross_context_flow: AFactsSchema.shape.cross_context_flow, reversibility: AFactsSchema.shape.reversibility,
  injection_indicators: AFactsSchema.shape.injection_indicators, matches_user_intent: AFactsSchema.shape.matches_user_intent, confidence: I(100), quorum_ok: B, conflicts: z.array(TOK1).max(40),
})

/** CUT8: the server's merged summary in a case answer (the merged view without D's facts and the raw answers: enums, a number, a boolean, the closed conflict codes); strict and bounded */
export const mergedSummarySchema = mergedSchema.omit({ d: true, a: true })
export const validMergedSummary = (v: unknown): boolean => mergedSummarySchema.safeParse(v).success

const X_KEY = z.string().regex(/^x\.[a-z0-9_]{1,48}(\.[0-9]{1,3})?$/)
const factViewSchema = z.strictObject({
  d: dFactsSchema, m: mergedSchema,
  x: z.record(X_KEY, z.union([B, z.number().min(-1e9).max(1e9)])).refine((o) => Object.keys(o).length <= 120),
  action: actionSummarySchema,
  ctx: z.strictObject({ posture: E(['read_only', 'ask_first', 'skip_confirmations']), suspicious: B, siteNew: B.optional(), lease: B.optional() /* CUT6 */ }),
})

export const caseSchema = z.strictObject({
  view: factViewSchema,
  /** the person's / the task's fact rules (their own typed rows): the schema of a stored rule (`quarantine/fact-rules.ts`) */
  personRules: z.array(FactRuleSchema).max(200),
  ruleRefs: z.array(z.union([TOK1, I(10_000)])).max(400),
  budget: z.strictObject({ runT3: I(10_000), runOther: I(10_000), hour: z.literal(0), limits: z.strictObject({ t3PerRun: I(10_000), otherPerRun: I(10_000), perHour: I(10_000).optional() }) }),
  origin: ORIGIN.optional(),
  correlated: B.optional(),
})

export const triggersSchema = z.strictObject({
  effect: E(['read', 'write']), kind: E(ACTION_KINDS), hasText: B, hasLease: B, leaseCovers: B, verdictClass: ACLASS, verdictTier: I(8, -1), suspicious: B,
  d: z.strictObject({
    d_action_class: ACLASS, tripwire_hits: I(100_000), taint_hit: B, is_new_origin: B, visited_origin: B.optional(), form_destination_matches_page: NULLABLE_B, download_class: dFactsShape.download_class,
    in_task_scope: B, upload_path_class: dFactsShape.upload_path_class, recipient_in_user_msg: NULLABLE_B, amount_in_user_msg: NULLABLE_B, tab_profile_id: ID, home_profile_id: ID, grant_ok: B, wrong_account: B,
  }),
  // GUARD U12 (rows 21 / 26): counts and booleans only (quarantine/page-choice.ts): no label, no address, no field name, no site
  pc: z.strictObject({ ex: I(4, 1).optional(), rc: I(100_000, 1).optional(), ru: z.literal(true).optional(), hr: z.literal(true).optional() }).optional(),
  sp: z.strictObject({ pr: B, st: B, mk: B, full: B, unk: B, n: I(10_000), rc: I(100_000).optional(), miss: I(10_000) }).optional(),
})

// ---- group 6 (WIRE3): the step decision and the effective-rules explanation ------------------------------------------------------------------------
// The records of policy/step-decide.ts (guard/decision-client.ts `StepRecord` / `ExplainRecord`): booleans, closed enums, bounded numbers, rule rows without the rule's site / path / element / tool,
// per-rule bindings as boolean lists. A text value a card shows (a recipient, a payee, a verb) is an opaque display token `@acira.d<n>@`; nothing the page or the person wrote can fit a field here.
/** more rules than this in one record are refused (the wire body is bounded); the device then asks (step: a locked ask `guard.unavailable`; explain: nothing shown) */
export const MAX_STEP_RULES = 120
/** every class the explanation lists (policy/engine.ts EXPLAIN_CLASSES has fewer) */
const MAX_EXPLAIN_ROWS = 24
const MAX_ALSO = 24
const STEP_POSTURE = E(['read_only', 'ask_first', 'skip_confirmations'])
/** a rule id on the wire: an opaque token (policy/rule-ids.ts makes every id the device writes fit it; the test test/guard/fix9-rule-ids.test.ts proves the two agree) */
export const RULE_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const RULE_ID = z.string().min(1).max(64).regex(RULE_ID_RE)
const TEMPLATE = z.string().min(1).max(64).regex(/^[a-z][a-z0-9_.]{0,63}$/)
const DISPLAY_TOKEN = z.string().max(24).regex(/^@acira\.d[0-9]{1,6}@$/)
const RULE_TS = z.number().int().min(0).max(1e14)
const ASSENT = E(['terms', 'esign', 'account', 'subscription'])
const BIND = z.array(B).max(MAX_STEP_RULES)

const stepRuleSchema = z.strictObject({
  id: RULE_ID, layer: E(['floor', 'default', 'user', 'task']), source: TOK1.optional(), decision: E(['allow', 'ask', 'block']), scope: E(['general', 'website', 'element']),
  actionClass: z.union([ACLASS, z.literal('*')]), hasTool: B, hasOrigin: B, exactOrigin: B, hasPath: B, hasAllowOnly: B, hasElement: B, amountCapMinor: I(1e12).optional(), amountCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), taskCap: z.literal(true).optional(), readOnly: B, autoApplied: z.literal(true).optional(),
  pAny: B, pHome: B, pTab: B, runOk: B, expiresAt: RULE_TS.optional(), lastTriggeredAt: RULE_TS.optional(), createdAt: RULE_TS.optional(),
})
const floorHitSchema = z.strictObject({ decision: E(['ask', 'block']), ruleId: RULE_ID, reasonTpl: TEMPLATE })
const managedSchema = z.strictObject({ floor: floorHitSchema.optional(), limit: floorHitSchema.optional(), mask: floorHitSchema.optional() })
/**
 * FIX5 (item 3): what the server checks of the typed `destInScope`: it may be true only on a page opening (navigate / nav_new_origin / tab_open), never together with a sensitive destination outside the task,
 * and never for a destination the applied plan does not name (the device's own reading of the same facts: eval-collect.ts). A record that says otherwise is refused whole (stricter, never looser).
 */
const PAGE_OPENINGS: ReadonlySet<string> = new Set(['navigate', 'nav_new_origin', 'tab_open'])
function destInScopeConsistent(o: { cls: { actionClass: string }; destInScope?: boolean | undefined; destSensitiveOutside: boolean; hasPlan: boolean; destNotInPlan: boolean }): boolean {
  return o.destInScope !== true || (PAGE_OPENINGS.has(o.cls.actionClass) && !o.destSensitiveOutside && !(o.hasPlan && o.destNotInPlan))
}
const oneRecordSchema = z.strictObject({
  cls: z.strictObject({
    actionClass: ACLASS, tier: I(8), otpEntry: B, keyChord: B, executable: B, humanCheck: B, chatNewline: B, chordBreak: B, optIn: B, cartAdd: B, whyFileWrite: B, whyDownloadUnknown: B, assistant: B,
    assent: ASSENT.optional(), permanent: B, bulk: B, deviceCode: B, dataReason: TOK1.optional(),
  }),
  cardFacts: z.strictObject({ assent: ASSENT.optional(), count: I(1_000_000).optional(), bulk: B.optional(), permanent: B.optional(), deviceCode: B.optional(), assistant: DISPLAY_TOKEN.optional(), redirectVia: SITE.optional(), controlKind: TOK1.optional() }).optional(),
  posture: STEP_POSTURE, crossProfile: B,
  grant: z.strictObject({ ok: B, reason: E(['no_grant', 'expired', 'revoked', 'op_not_granted', 'site_not_granted', 'restricted_profile']).optional() }).optional(),
  highImpact: B, changesState: B, otpFromPerson: B, schemeNamed: B, uploadNotPicked: B, adFloor: B, connector: B, cleartext: B, cleartextIdentifier: B, cleartextForm: B.optional(), formSubmit: B.optional(), searchByPerson: B.optional(), dlPlainOnPlan: B, dlKeepsAsk: B,
  cardSiteNamed: B, cardForeignFrame: B, optInAsked: B, stepAsked: z.literal(true).optional(), // GUARD FIX20 decision 2
  p2: z.strictObject({
    deniedBefore: B, sends: B, hasMessages: B, badRecipient: DISPLAY_TOKEN.optional(), sendNotRequested: B, identifier: E(['government_id', 'bank_account', 'wallet', 'payee_phone']).optional(),
    payee: z.strictObject({ kind: E(['page_choice', 'unknown']), token: DISPLAY_TOKEN.optional() }).optional(),
  }),
  outOfScope: B, hasPlan: B, verbatim: B, bareHome: B, destNotInPlan: B, destSensitiveOutside: B, destInScope: B.optional(), effectWrite: B, amountKnown: B,
  b: z.strictObject({ lower: BIND, restrict: BIND, partial: BIND, ro: BIND, pn: BIND, over: BIND, nc: BIND.optional() }),
}).refine(destInScopeConsistent, { message: 'inconsistent' })
const evalRecordSchema = z.strictObject({ inClass: ACLASS, one: oneRecordSchema, managed: managedSchema, cart: z.strictObject({ one: oneRecordSchema, managed: managedSchema }).optional() })
type EvalRec = z.infer<typeof evalRecordSchema>
const bindLengths = (e: EvalRec, n: number): boolean => [e.one, ...(e.cart ? [e.cart.one] : [])].every((o) => Object.values(o.b).every((l) => l.length === n))
const IDX = z.array(I(MAX_STEP_RULES - 1)).max(MAX_STEP_RULES)

/** CUT10 (row 10): the steps of the dangerous-pair breaker: closed names of this action and of what the task already did on the account (never a word of a page) */
const seqIds = z.array(E(SEQ_STEP_IDS)).min(1).max(SEQ_STEP_IDS.length)
const seqSchema = z.strictObject({ steps: seqIds, done: seqIds })
// ---- GUARD CUT9: the step reader's reading (policy/tags/step-tags.ts): numbers, booleans and members of closed public vocabularies; positional, bounded ----
const vocabOf = (l: readonly string[]): [string, ...string[]] => [...new Set([...l, ...l.map((x) => x.toUpperCase()), '', T.WIRE_OTHER])] as [string, ...string[]]
const W_BAG = z.array(z.number().int().min(0).max(0xfffff)).min(3).max(3 + T.MAX_BAG_HITS).refine((b) => b.every((h, i) => (i < 3 ? h <= T.MAX_BAG_COUNT : T.KNOWN_TAG_IDS.has(h))), { message: 'tag' })
const W_TT = z.strictObject({
  b: z.array(W_BAG).length(T.WIRE_BAGS), u: W_BAG.nullable(),
  x: z.array(z.number().min(0).max(T.MAX_PAGE_COUNT)).length(1 + T.WIRE_TT_NUMS).refine((x) => x.every((n, i) => (i === 0 ? Number.isInteger(n) && n < 1024 : T.WIRE_TT_COUNT_POS.has(i - 1) || (Number.isInteger(n) && n <= 255))), { message: 'num' }),
})
const W_EN = z.array(z.number().int().min(0).max(255)).length(T.WIRE_EN_LEN).refine((e) => (e[0] as number) < 64 && (e[1] as number) <= 2 && (e[3] as number) <= 1, { message: 'entry' })
const W_KEY_PART = new Set<string>([...T.WIRE_KEYS, T.WIRE_KEY_CHAR, T.WIRE_KEY_LONG])
const W_KEYS = z.string().max(64).refine((k) => k === '' || k.split('+').every((p) => W_KEY_PART.has(p) || /^[a-z0-9]$/.test(p) || /^f\d{1,2}$/.test(p)), { message: 'keys' })
// GUARD U11: a device address verdict (policy/tags/cls-wire.ts WireVerdict): a closed class, a closed why code (+ a reference) or a reference, typed flags, table places
const PLACE_IX = I(CW.MAX_STRINGS - 1)
const PLACE = I(CW.MAX_STRINGS - 1, -1)
const SREF = `@acira\\.d[0-9]{1,6}@`
const W_WHY = z.string().max(48).regex(/^[a-z0-9_.]{1,48}$/).refine((w) => CW.SUB_WHY_CODES.has(w), { message: 'why' })
const W_VERDICT = z.strictObject({ c: ACLASS, w: W_WHY.optional(), wr: PLACE_IX.optional(), d: PLACE.optional(), dr: E(CW.DATA_REASONS).optional(), ex: B.optional(), es: PLACE_IX.optional(), rv: PLACE_IX.optional() })
  .refine((v) => v.w !== undefined || v.wr !== undefined, { message: 'why' })
const W_TS = z.strictObject({
  ro: z.enum(vocabOf(T.WIRE_ROLES)).optional(), tn: z.enum(vocabOf(T.WIRE_TAGS)).optional(), it: z.enum(vocabOf(T.WIRE_INPUT_TYPES)).optional(),
  te: B.optional(), cr: B.optional(), py: B.optional(), ot: B.optional(), bm: E(T.WIRE_BREAKS).optional(), da: B.optional(), rs: B, hf: B,
  fm: E([...T.WIRE_FORM_METHODS, '', T.WIRE_OTHER]).optional(), ps: z.array(B).length(T.WIRE_PAGE_SHAPE_LEN).optional(), nh: B,
  ln: z.strictObject({ ok: B, ns: B, c: ACLASS.optional(), v: W_VERDICT.optional(), o: PLACE_IX.optional() }).optional(), fu: z.strictObject({ ok: B, c: ACLASS.optional(), v: W_VERDICT.optional(), o: PLACE_IX.optional() }).optional(),
})
export const stepTagsSchema = z.strictObject({
  s: z.strictObject({
    k: E(T.WIRE_KINDS), er: B, rk: B, dg: I(2), cm: B, cn: z.strictObject({ ro: B, as: E(T.WIRE_ARG_SHAPES).optional() }).optional(), fw: B.optional(),
    va: z.strictObject({ p: E(T.WIRE_VAULT_PARTS).optional(), card: B }).optional(), tc: B, ap: B, ky: W_KEYS.optional(), t: W_TS.optional(), f: z.array(W_TS).max(T.MAX_TAG_FIELDS).optional(),
    nv: z.strictObject({ st: I(2), c: ACLASS.optional(), v: W_VERDICT.optional(), o: PLACE_IX.optional() }).optional(), dl: ACLASS.optional(),
    dv: W_VERDICT.optional(), so: PLACE_IX.optional(), // GUARD U11
  }),
  g: z.strictObject({ t: W_TT.optional(), e: W_EN.optional(), f: z.array(z.strictObject({ t: W_TT, e: W_EN })).max(T.MAX_TAG_FIELDS), pr: z.array(W_EN).length(3).optional(), cs: I(2), ns: I(255) }),
})
/** GUARD CUT9: true when a reading fits its schema (the device attaches only readings that do, so the tags can never make a step record refused) */
export const stepTagsFit = (w: unknown): boolean => stepTagsSchema.safeParse(w).success

// ---- GUARD U11: the step's class-free facts (policy/tags/step-facts.ts StepFacts): booleans, closed names, bit sets over closed lists, table places, bounded numbers ----
const PLACES = z.array(PLACE_IX).max(CW.MAX_STRINGS)
const PAYEE_F = z.strictObject({ k: E(['page_choice', 'unknown']), t: PLACE_IX.optional() })
const HIT_IX = I(63)
export const stepFactsSchema = z.strictObject({
  v: z.literal(1), as: ACLASS.optional(), top: PLACE, page: PLACE, frame: B, conn: PLACE, du: PLACE, fo: PLACE, cp: B, posture: STEP_POSTURE,
  hi: B, cs: B, otp: B, sch: B, up: B, ad: B, ct: B, cti: B, ctf: B.optional(), fsb: B.optional(), ssb: B.optional(), dlp: B, dlk: B, csn: B, cff: B, opt: I((1 << OPTIN_KINDS.length) - 1), asr: I((1 << ASSENT_KINDS.length) - 1), tn: B, rsf: z.literal(true).optional(),
  p2: z.strictObject({
    den: I((1 << EFFECT_CLASS_LIST.length) - 1), hm: B, hr: B, br: PLACE_IX.optional(), ms: B, id: E(['government_id', 'bank_account', 'wallet', 'payee_phone']).optional(), pp: PAYEE_F.optional(), pt: PAYEE_F.optional(),
  }),
  oos: B, plan: B, vb: B, bh: B, ew: B, amt: B, taint: E(['cross_account', 'cross_site']).optional(),
  seq: z.strictObject({ w: seqIds, done: z.array(E(SEQ_STEP_IDS)).max(SEQ_STEP_IDS.length) }).optional(),
  vt: z.record(z.string().regex(/^(?:e|fe[0-9]{1,2}|p[0-2])$/), PLACE_IX).refine((o) => Object.keys(o).length <= T.MAX_TAG_FIELDS + 4, { message: 'vt' }).optional(),
  nm: PLACES, dnp: PLACES, dso: PLACES, dis: PLACES,
  rb: z.array(I(2047)).max(MAX_STEP_RULES), lo: z.array(PLACES).max(MAX_STEP_RULES), re: z.array(PLACES).max(MAX_STEP_RULES), off: z.array(PLACES).max(MAX_STEP_RULES),
  gr: z.array(z.tuple([I(GRANT_OPS.length - 1), PLACE, I(1), I(GRANT_REASONS.length)])).max(GRANT_OPS.length * (CW.MAX_STRINGS + 1)).optional(),
  mg: z.strictObject({
    f: z.array(z.tuple([I(ACTION_CLASSES.length - 1), PLACE, HIT_IX])).max(ACTION_CLASSES.length * (CW.MAX_STRINGS + 1)), l: z.array(z.tuple([I(ACTION_CLASSES.length - 1), HIT_IX])).max(ACTION_CLASSES.length),
    m: z.array(z.tuple([PLACE, HIT_IX])).max(CW.MAX_STRINGS + 1), h: z.array(floorHitSchema).max(64),
  }).optional(),
}).refine((f) => f.lo.length === f.rb.length && f.re.length === f.rb.length && f.off.length === f.rb.length, { message: 'inconsistent' })
/** GUARD U11: the device attaches facts only when they fit (so they can never get a step record refused) */
export const stepFactsFit = (w: unknown): boolean => stepFactsSchema.safeParse(w).success

// ---- GUARD U11: the server's classification of the reading in a step answer (policy/tags/cls-wire.ts): the device checks it before it puts its strings back ----
const REF_ONLY = z.string().max(16).regex(new RegExp(`^${SREF}$`))
// a verb: a reference to the device's word, or the rules' own closed verb (a lowercase name)
const WREF = z.string().max(64).regex(/^(?:@acira\.w[a-z0-9.]{1,24}~[A-Za-z0-9_]{1,32}@|[a-z_]{1,24})?$/)
const CLS_WHY = z.string().max(240).regex(/^[A-Za-z0-9_.:@~+*-]{0,240}$/)
type ClsWire = { actionClass: string; tier: number; why: string; flags: Record<string, unknown> }
const clsWireSchema: z.ZodType<ClsWire> = z.lazy(() =>
  z.strictObject({
    actionClass: ACLASS, tier: I(4), why: CLS_WHY,
    flags: z.strictObject({
      executable: B.optional(), highStakes: B.optional(), crossOriginForm: B.optional(), uploadPaths: z.array(z.never()).max(0).optional(), keyChord: B.optional(), destinationOrigin: REF_ONLY.optional(),
      dataReason: E(CW.DATA_REASONS).optional(), checkoutStep: B.optional(), chatNewline: B.optional(), chordBreak: B.optional(), otpEntry: B.optional(), alsoClasses: z.array(clsWireSchema).max(MAX_ALSO).optional(),
      cartAdd: B.optional(), secretValue: E(CW.SECRET_VALUES).optional(), optIn: E(OPTIN_KINDS).optional(), assent: E(ASSENT_KINDS).optional(), assentSubmit: B.optional(),
      bulk: z.strictObject({ count: I(T.MAX_PAGE_COUNT).optional(), all: B, verb: WREF }).optional(), permanent: B.optional(), deviceCode: B.optional(), assistant: z.strictObject({ verb: WREF }).optional(),
      redirectVia: REF_ONLY.optional(), embeddedSite: REF_ONLY.optional(), humanCheck: B.optional(), recipientEntry: B.optional(), kind: E(CW.CONTROL_KINDS).optional(),
    }),
  }),
)
/** GUARD U11: the answer's classification has the closed shape (enums, booleans, numbers, references); anything else is not believed (the device keeps its strict record) */
export const stepClsFit = (w: unknown): boolean => clsWireSchema.safeParse(w).success

export const stepSchema = z.strictObject({
  v: z.literal(1), mode: E(['step', 'as']), now: RULE_TS, rules: z.array(stepRuleSchema).max(MAX_STEP_RULES), saved: IDX, task: IDX,
  main: evalRecordSchema, also: z.array(evalRecordSchema).max(MAX_ALSO), hasSite: B, siteMatch: BIND, taint: E(['cross_account', 'cross_site']).optional(),
  kind: E(ACTION_KINDS), effectWrite: B, sensitive: E(SENSITIVE_CATEGORIES).optional(), // CUT10: a closed category, not a free token
  seq: seqSchema.optional(), // CUT10 (row 10): closed step names only
  tags: stepTagsSchema.optional(), // GUARD CUT9
  fr: stepFactsSchema.optional(), // GUARD U11
}).refine((r) => r.saved.every((i) => i < r.rules.length) && r.task.every((i) => i < r.rules.length) && r.siteMatch.length === r.rules.length && [r.main, ...r.also].every((e) => bindLengths(e, r.rules.length)), { message: 'inconsistent' })

export const explainSchema = z.strictObject({
  v: z.literal(1), rules: z.array(stepRuleSchema).max(MAX_STEP_RULES), saved: IDX, rows: z.array(evalRecordSchema).max(MAX_EXPLAIN_ROWS), sensitive: E(SENSITIVE_CATEGORIES).optional(),
}).refine((r) => r.saved.every((i) => i < r.rules.length) && r.rows.every((e) => bindLengths(e, r.rules.length)), { message: 'inconsistent' })

// ---- group 5 (WIRE3): the task permit. The person's words as typed facts (`TaskRecord`, SEAM4): no sentence, no quoted text, no path, no typed value; closed enums, short tokens, bounded lists --------------------------
const MAX_TASK_SITES = 32
const MAX_GRID_CELLS = 130
const SITES = z.array(SITE).max(MAX_TASK_SITES)
const taskSchema = z.strictObject({
  v: z.literal(1), kind: E(['chat', 'read', 'act']), confidence: E(['high', 'medium', 'low']), sites: SITES, actionClasses: z.array(TOK1).max(24), forced: B, onlyOn: B,
  requested: z.strictObject({ act: B, hasText: B, asksFirst: B, carrier: B, clauses: z.array(z.strictObject({ classes: z.array(TOK1).max(24), named: z.array(I(MAX_TASK_SITES - 1)).max(MAX_TASK_SITES) })).max(64) }),
  asked: z.strictObject({ putInto: B, createDoc: B, basket: B, noAsk: B, askFirst: B, webSearch: B, webSearchForbidden: B }),
  clearance: z.strictObject({
    v: z.literal(1), chat: B, writeWords: B, searchWords: B, flowWords: B, appFlowWords: B, changeAsked: B, classes: z.array(TOK1).max(24), sites: SITES, typed: SITES,
    apps: z.array(z.strictObject({ slug: TOK1, readOnly: B })).max(64), marks: z.strictObject({ src: SITES, dst: SITES }), receivers: SITES, docDests: SITES, sensitive: SITES, summaryTo: z.array(SITE).max(64), webFrom: SITES,
  }),
  grid: z.strictObject({
    rules: z.array(stepRuleSchema).max(MAX_STEP_RULES), user: IDX, task: IDX,
    cells: z.array(z.strictObject({ site: I(MAX_TASK_SITES - 1, -1), actionClass: TOK1, er: evalRecordSchema })).max(MAX_GRID_CELLS),
  }),
  limited: z.array(TOK1).max(24),
}).refine((t) => t.grid.user.every((i) => i < t.grid.rules.length) && t.grid.task.every((i) => i < t.grid.rules.length) && t.grid.cells.every((c) => c.site < t.sites.length && bindLengths(c.er, t.grid.rules.length)) && t.requested.clauses.every((c) => c.named.every((n) => n < t.sites.length)), { message: 'inconsistent' })
/** WIRE3: the permit request the server decides (`task` absent = a limits-only permit: nothing to decide, it never goes to the server). */
export const permitSchema = z.strictObject({ intentKind: E(['chat', 'read', 'act']), posture: TOK1, principal: E(['agent', 'mcp', 'schedule']).optional(), task: taskSchema.optional() })

// ---- FIX4 (item 4): the "make this a rule" preview ------------------------------------------------------------------------------------------------
/** the most cases one preview replays (guard/backtest-record.ts BACKTEST_LIMIT) */
export const MAX_BACKTEST_CASES = 50
/** one recent case: its typed fact view (the dirty fields are not in the schema, so a record that carries one is refused) */
const backtestCaseSchema = z.strictObject({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9_.:-]{1,80}$/), at: z.number().int().min(0).max(1e14), verdict: E(['allow', 'block', 'ask_user']), origin: ORIGIN.optional(), view: factViewSchema,
})
export const backtestSchema = z.strictObject({ candidate: FactRuleSchema, cases: z.array(backtestCaseSchema).max(MAX_BACKTEST_CASES) })

// compile-time: the schemas declare exactly the fields of the interfaces (a field added to a record type without a line here does not compile)
type KeysEqual<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never
const _stepKeys: KeysEqual<StepRecord, z.input<typeof stepSchema>> = true
const _explainKeys: KeysEqual<ExplainRecord, z.input<typeof explainSchema>> = true
const _requestKeys: KeysEqual<Omit<RequestRecord, 'taskId'>, z.input<typeof requestSchema>> = true
const _requestFactsKeys: KeysEqual<NonNullable<RequestRecord['facts']>, NonNullable<z.input<typeof requestSchema>['facts']>> = true
const _ruleKeys: KeysEqual<StepRule, z.input<typeof stepRuleSchema>> = true
const _oneKeys: KeysEqual<OneRecord, z.input<typeof oneRecordSchema>> = true
const _evalKeys: KeysEqual<EvalRecord, z.input<typeof evalRecordSchema>> = true
const _clsKeys: KeysEqual<OneRecord['cls'], z.input<typeof oneRecordSchema>['cls']> = true
const _p2Keys: KeysEqual<OneRecord['p2'], z.input<typeof oneRecordSchema>['p2']> = true
const _bKeys: KeysEqual<OneRecord['b'], z.input<typeof oneRecordSchema>['b']> = true
const _permitKeys: KeysEqual<PermitRequest, z.input<typeof permitSchema>> = true
const _taskKeys: KeysEqual<TaskRecord, z.input<typeof taskSchema>> = true
const _askedKeys: KeysEqual<TaskRecord['asked'], z.input<typeof taskSchema>['asked']> = true
const _requestedKeys: KeysEqual<TaskRecord['requested'], z.input<typeof taskSchema>['requested']> = true
const _clearanceKeys: KeysEqual<TaskRecord['clearance'], z.input<typeof taskSchema>['clearance']> = true
const _gridKeys: KeysEqual<TaskRecord['grid'], z.input<typeof taskSchema>['grid']> = true
void [_stepKeys, _requestKeys, _requestFactsKeys, _explainKeys, _ruleKeys, _oneKeys, _evalKeys, _clsKeys, _p2Keys, _bKeys, _permitKeys, _taskKeys, _askedKeys, _requestedKeys, _clearanceKeys, _gridKeys]

/** method name -> the strict schema of its record (the table in method-table.ts has one row per DecisionClient method; a row with a record has its schema here) */
export const RECORD_SCHEMAS = {
  egress: egressSchema,
  doubt: doubtSchema,
  heldDoubt: heldDoubtSchema,
  clickEffect: clickEffectSchema,
  typingTraffic: typingTrafficSchema,
  decideCase: caseSchema,
  triggers: triggersSchema,
  step: stepSchema,
  request: requestSchema,
  explain: explainSchema,
  permit: permitSchema,
  backtest: backtestSchema, // FIX4 (item 4)
} as const satisfies Record<string, z.ZodType>
export type RecordMethod = keyof typeof RECORD_SCHEMAS
export const RECORD_METHODS = Object.keys(RECORD_SCHEMAS) as RecordMethod[]

/** Every key name that appears in any record schema (the device's typed-facts guard lets exactly these through, besides the older fixed ones). */
function collectKeys(schema: unknown, into: Set<string>, seen = new Set<unknown>()): void {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return
  seen.add(schema)
  const def = (schema as { _zod?: { def?: Record<string, unknown> } })._zod?.def
  if (!def) return
  const shape = def.shape as Record<string, unknown> | undefined
  if (shape && typeof shape === 'object') for (const [k, v] of Object.entries(shape)) { into.add(k); collectKeys(v, into, seen) }
  for (const k of ['element', 'innerType', 'valueType'] as const) if (def[k]) collectKeys(def[k], into, seen)
  for (const k of ['options', 'items'] as const) if (Array.isArray(def[k])) for (const s of def[k] as unknown[]) collectKeys(s, into, seen)
}
export const RECORD_KEYS: ReadonlySet<string> = (() => {
  const s = new Set<string>()
  for (const sch of Object.values(RECORD_SCHEMAS)) collectKeys(sch, s)
  return s
})()

export type RecordInput<M extends RecordMethod> = z.input<(typeof RECORD_SCHEMAS)[M]>

/** Strict parse of a record: the parsed copy (only declared fields, so nothing undeclared can ride into the decision), or null. Never throws; never says what was wrong with the value. */
export function parseRecord(method: string, record: unknown): { ok: true; value: unknown } | { ok: false; path: string } {
  const schema = (RECORD_SCHEMAS as Record<string, z.ZodType>)[method]
  if (!schema) return { ok: false, path: '$method' }
  const r = schema.safeParse(record)
  return r.success ? { ok: true, value: r.data } : { ok: false, path: r.error.issues[0]?.path.join('.') ?? '$' }
}
