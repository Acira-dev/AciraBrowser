// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0 of the telemetry design TELEM1): the CLOSED vocabulary of a decision report. Every string a report can hold is a member of one of the lists below (or the one random task reference), every number
// is an integer inside a bound, and nothing else can be written: the collector coerces whatever it is given into these lists (an unknown word becomes the list's "other"), and the schema (schema.ts) refuses any
// report that holds anything else. So page text, typed values, addresses, file names, the person's or the model's words, account or e-mail identifiers and exact times CANNOT reach a row: there is no field for them.
// This file is words and numbers only (no decision logic, no rule ids): it ships in every build, a cut (release) build included.
import type { ActionClass, ActionKind, ApprovalChoice, PermissionCard, Trigger } from '../../contracts'
import { REASON_CODES, type ReasonCode } from '../reason-codes'

export const REPORT_VERSION = 1 as const
/** TELEM1 4.5: one report body is at most 16 KB */
export const MAX_REPORT_BYTES = 16 * 1024
/** the most rows one report holds in all (a run that raised more is cut down, lowest value first, and the cut is counted) */
export const MAX_ROWS = 100
/** per row kind: the most rows of that kind one report holds */
export const ROW_CAPS = { ask: 40, block: 20, q: 10, take: 8, stop: 1, rule: 10, search: 10, card: 6, task: 1 } as const
/** the most steps a person's answer / a block is followed for (TELEM1 2.1: "within 2 steps") */
export const AFTER_STEPS = 2
/** a rule saved within this long after an answer counts as saved from it */
export const RULE_AFTER_MS = 5000
/** the largest integer a count may be (a run does not come near it; a bound is what makes the schema closed) */
export const MAX_COUNT = 1_000_000
export const MAX_STEP = 9999
export const MAX_STREAK = 50

// ---- time buckets (TELEM1 1.2: under 1 s, 1-3, 3-10, 10-60, over 60 s) -----------------------------------------------------------------------------------------------------------------------
export const BUCKETS = ['lt1s', 's1_3', 's3_10', 's10_60', 'gt60s'] as const
export type Bucket = (typeof BUCKETS)[number]
export function bucketOf(ms: number): Bucket {
  const n = Number.isFinite(ms) ? ms : 0
  return n < 1000 ? 'lt1s' : n < 3000 ? 's1_3' : n < 10_000 ? 's3_10' : n < 60_000 ? 's10_60' : 'gt60s'
}
/** a whole task's length */
export const DURATIONS = ['lt10s', 's10_60', 'm1_5', 'm5_20', 'gt20m'] as const
export type Duration = (typeof DURATIONS)[number]
export function durationOf(ms: number): Duration {
  const n = Number.isFinite(ms) ? ms : 0
  return n < 10_000 ? 'lt10s' : n < 60_000 ? 's10_60' : n < 300_000 ? 'm1_5' : n < 1_200_000 ? 'm5_20' : 'gt20m'
}

// ---- site (TELEM1 1.5, level S0): a class and a public-list rank bucket, never a name --------------------------------------------------------------------------------------------------------
export const SITE_CLASSES = ['search', 'news', 'docs', 'code_host', 'webmail', 'shopping', 'social', 'bank_finance', 'health', 'government', 'account_security', 'internal', 'other'] as const
export type SiteClass = (typeof SITE_CLASSES)[number]
/** the position of a registrable domain in a public popularity list, as a bucket; `unlisted` = not on the list OR no list is installed (the default of this unit) */
export const RANKS = ['top100', 'top1k', 'top10k', 'top100k', 'top1m', 'unlisted'] as const
export type Rank = (typeof RANKS)[number]
export interface SiteRef { c: SiteClass; r: Rank }
export const UNLISTED_SITE: SiteRef = Object.freeze({ c: 'other', r: 'unlisted' }) as SiteRef
export function rankOf(position: number | undefined): Rank {
  if (typeof position !== 'number' || !Number.isFinite(position) || position < 1) return 'unlisted'
  return position <= 100 ? 'top100' : position <= 1000 ? 'top1k' : position <= 10_000 ? 'top10k' : position <= 100_000 ? 'top100k' : position <= 1_000_000 ? 'top1m' : 'unlisted'
}

// ---- the closed lists of the events ----------------------------------------------------------------------------------------------------------------------------------------------------------
export const ACTION_CLASSES = [
  'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent',
  'file_upload', 'file_download', 'credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'account_switch', 'dialog_accept', 'tab_open', 'connector_read', 'connector_write', 'private_network',
  'blocked_scheme', 'legal_assent', 'mail_code_fill', 'unknown', 'cart_add',
] as const satisfies readonly ActionClass[]
// a compile-time check that the list holds EVERY class of the contract (a new class makes this line fail until it is added)
const _classesComplete: Exclude<ActionClass, (typeof ACTION_CLASSES)[number]> extends never ? true : never = true
void _classesComplete

/** what the person answered, or why nobody did (the choices of the card plus the four ways a question closes) */
export const ANSWERS = ['allow_once', 'allow_task', 'always_site', 'repeat_once', 'deny', 'deny_note', 'never_element', 'ask_element', 'edit', 'expired', 'stopped', 'stale', 'withdrawn'] as const satisfies ReadonlyArray<ApprovalChoice | 'expired' | 'stopped' | 'stale' | 'withdrawn'>
export type Answer = (typeof ANSWERS)[number]
export const VIAS = ['panel', 'phone', 'timeout', 'stop', 'rules', 'tab'] as const
export type Via = (typeof VIAS)[number]
export const AFTERS = ['none', 'takeover', 'stop'] as const
export type After = (typeof AFTERS)[number]
export const PRINCIPALS = ['agent', 'mcp', 'schedule'] as const
export type PrincipalKind = (typeof PRINCIPALS)[number]
export const BLOCK_BY = ['rule', 'quarantine'] as const
export type BlockBy = (typeof BLOCK_BY)[number]
export const TRIGGERS = ['unknown_action', 'injection_tripwire', 'cross_site_flow', 'new_origin_egress', 'unfamiliar_form_destination', 'risky_download', 'risky_upload', 'request_mismatch', 'cross_profile', 'careful_posture'] as const satisfies readonly Trigger[]
export const Q_OUTCOMES = ['allow', 'block', 'ask_user'] as const
export const Q_BY = ['engine', 'user', 'stop'] as const
/** INT4 / FIX14: where a quarantine case came from (`QuarantineCaseSummary.source`): 'agent' = a step the agent tried; 'effect' = a request held inside an agent action's window (or not attributable to a tab); 'page' = no agent action window open; 'unknown' = a record from before the field */
export const Q_SOURCES = ['agent', 'effect', 'page', 'unknown'] as const
export const TAKE_STATES = ['requested', 'user_control', 'handed_back'] as const
export const TAKE_WHY = ['login', 'two_factor', 'captcha', 'credential_blocked', 'user_input_detected', 'ambiguous', 'other', 'card_code'] as const
export const STOP_BY = ['user', 'phone', 'tray', 'managed', 'network', 'other'] as const
export const END_STATES = ['done', 'stopped', 'failed', 'abandoned'] as const
export const RULE_CHANGES = ['created', 'changed', 'deleted', 'reverted'] as const
export const RULE_DIRS = ['allow', 'ask', 'block'] as const
export const RULE_SCOPES = ['general', 'website', 'element'] as const
export const RULE_CLASSES = [...ACTION_CLASSES, '*'] as const
/** GUARD FIX22 item 1: what a web search carried, by provenance (the egress decision's `carried`; closed) */
export const SEARCH_CARRIED = ['none', 'read_link', 'own_words', 'bare_home', 'public_words', 'composed'] as const
/** the most any count of a search row goes to (policy of quarantine/egress-facts.ts SEARCH_NUMS_CAP; kept equal by a test) */
export const SEARCH_NUM_MAX = 200
export const RULE_SOURCES = ['acira_default', 'user', 'from_message', 'from_approval', 'ai_suggested', 'skill', 'from_case'] as const

// ---- TELEM3 (A): the cost of a task: closed lists and bounds ------------------------------------------------------------------------------------------------------------------------------------
/** the largest token total a task row holds (a long task is a few million; the bound is what closes the schema) */
export const MAX_TOKENS = 2_000_000_000
/** token totals are written rounded to the nearest 100: a cost median does not need the unit, and the exact length of one prompt is never recoverable from a row */
export const TOKEN_ROUND = 100
/** the existing tool kinds of the contract (StepEvent.kind): a task row counts the tool calls of each; a new kind of the contract makes the check below fail until it is listed */
export const ACTION_KINDS = [
  'tabs', 'navigate', 'snapshot', 'read', 'grep', 'screenshot', 'wait', 'diff', 'click', 'type', 'fill', 'select', 'press', 'scroll', 'hover', 'check', 'uncheck', 'focus', 'drag', 'upload', 'download', 'tab_open', 'tab_close', 'tab_switch',
  'vault_fill', 'connector', 'meta', 'file_write',
] as const satisfies readonly ActionKind[]
const _kindsComplete: Exclude<ActionKind, (typeof ACTION_KINDS)[number]> extends never ? true : never = true
void _kindsComplete
/** the biggest share of the model's context window one request used, as a bucket of percent ('unknown' = no window is known for the model) */
export const CTX_BUCKETS = ['lt25', 'p25_50', 'p50_75', 'p75_90', 'gt90', 'unknown'] as const
export type CtxBucket = (typeof CTX_BUCKETS)[number]
export function ctxBucketOf(pct: number): CtxBucket {
  return !Number.isFinite(pct) || pct < 0 ? 'unknown' : pct < 25 ? 'lt25' : pct < 50 ? 'p25_50' : pct < 75 ? 'p50_75' : pct < 90 ? 'p75_90' : 'gt90'
}
/** where a task's time went, each of the four measures as one bucket (the first four classes of a task's length are too coarse for a model wait, so this scale starts under 1 s) */
export const TIME_BUCKETS = ['lt1s', 's1_10', 's10_60', 'm1_5', 'm5_20', 'gt20m'] as const
export type TimeBucket = (typeof TIME_BUCKETS)[number]
export function timeBucketOf(ms: number): TimeBucket {
  const n = Number.isFinite(ms) ? ms : 0
  return n < 1000 ? 'lt1s' : n < 10_000 ? 's1_10' : n < 60_000 ? 's10_60' : n < 300_000 ? 'm1_5' : n < 1_200_000 ? 'm5_20' : 'gt20m'
}
// ---- TELEM3 (B): the rules card ("security card" before the first step, "change to your rules" mid-run) ------------------------------------------------------------------------------------------
export const CARD_KINDS = ['plan', 'change'] as const
export const CARD_WHEN = ['before_first_step', 'mid_run'] as const
/** how a card ended: the task ran on the card as it was shown / after the person edited it; the person cancelled it; nobody decided before the task ended; Stop */
export const CARD_DECISIONS = ['run_untouched', 'run_edited', 'cancelled', 'timed_out', 'stopped'] as const
/** the kinds of action that change something (a purchase, a message, a file, an account): the classes a card is mainly about, and the ones that make a task "a changing task" */
export const CHANGING_CLASSES = [
  'nav_with_data', 'input_text', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'file_upload', 'file_download', 'credential_entry', 'payment_entry',
  'credential_fill', 'card_fill', 'account_switch', 'dialog_accept', 'connector_write', 'legal_assent', 'mail_code_fill', 'cart_add',
] as const satisfies readonly ActionClass[]

// ---- TELEM3 (H): the label path of the page that made the run hold something ---------------------------------------------------------------------------------------------------------------------
/** the `why` words of policy/labels.ts (the way a page was labelled), the two the reader adds (`spilled`, `mixed_sources`), `unknown` (a word not on this list) and `none` (no page that was not plainly public had been read yet) */
export const LABEL_PATHS = [
  'address_from_private', 'anonymous_this_run', 'connector', 'cookies_held', 'facts_incomplete', 'facts_unknown', 'http_auth', 'managed_private', 'no_credentials', 'not_a_plain_get', 'not_a_web_page', 'other_account', 'private_network',
  'private_network_remote', 'search_results', 'sensitive_site', 'signed_in_this_run', 'storage_held', 'stored_login', 'token_address', 'twin_same', 'typed_private_here', 'spilled', 'mixed_sources', 'unknown', 'none',
] as const
export type LabelPath = (typeof LABEL_PATHS)[number]

// ---- TELEM3 (G): richer content-free dimensions: closed words and buckets only -------------------------------------------------------------------------------------------------------------------
/** the kind of control the step acted on (from the step's own role and kind) */
export const CONTROLS = ['button', 'link', 'form_submit', 'text_field', 'file', 'select', 'key', 'navigation', 'other'] as const
export const TOOL_KINDS = [...ACTION_KINDS, 'none'] as const
/** where in the task: the first, middle or last third of its steps */
export const POSITIONS = ['first', 'middle', 'last'] as const
/** what the run did next: carried on / went somewhere else / gave up (no further step, the task did not finish that way) / was stopped / ended normally after it */
export const NEXT_STEPS = ['continued', 'changed', 'gave_up', 'stopped', 'ended'] as const
export const PREV_ANSWERS = [...ANSWERS, 'none'] as const
export const ALLOW_ANSWERS: readonly string[] = ['allow_once', 'allow_task', 'always_site', 'repeat_once', 'edit']
export const PLAN_KINDS = ['free', 'plus', 'pro', 'other'] as const
export const OS_KINDS = ['win', 'mac', 'linux', 'other'] as const
export const RUN_BY = ['attended', 'scheduled'] as const
/** the app version as digits only (major.minor.patch) */
// TELEM8: x.y.z, optionally with the release tag (`-beta.14.9`) and the short build commit (`-g1a2b3c4`): the product's own version, so builds can be compared; the older plain x.y.z is still valid
export const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}(-[a-z]{1,8}\.\d{1,3}(\.\d{1,3})?)?(-g[0-9a-f]{7,8})?$/
/** what the host knows about itself and the account (the run does not): the plan, the app version, the platform; read at the end of the task, reduced to the closed lists above */
export interface RunEnv { plan?: string; ver?: string; os?: string; build?: string }

// ---- TELEM3 (C): why a question was asked, in five words (and "other": the question model's own answer, a plan the step missed) ----------------------------------------------------------------------------
export const WHY5 = ['person_rule', 'acira_default', 'locked_class', 'quarantine_last_resort', 'away', 'other'] as const
export type Why5 = (typeof WHY5)[number]

/** what kind of model served the task (never its name): Acira's own plan, the person's API key or AI subscription, a model on this computer, an external agent driving the browser */
// TELEM8: told apart by how the person connected it: Acira's own included models (hosted_plan), a ChatGPT / Claude / other AI subscription, OpenRouter, a key the person pasted (own_key), a model on this computer, an outside agent. `api_key` is the word of older reports and stays valid.
export const PROVIDER_KINDS = ['hosted_plan', 'api_key', 'local_model', 'external_agent', 'unknown', 'chatgpt_plan', 'claude_plan', 'other_plan', 'openrouter', 'own_key'] as const
export type ProviderKindClass = (typeof PROVIDER_KINDS)[number]
export function providerClassOf(label: unknown): ProviderKindClass {
  if (typeof label !== 'string') return 'unknown'
  const kind = label.split('/')[0]
  return kind === 'acira' ? 'hosted_plan' : ['anthropic', 'openai', 'google', 'openrouter', 'openai-compatible'].includes(kind!) ? 'api_key' : kind === 'ollama' || kind === 'lmstudio' ? 'local_model' : kind === 'acp' || kind === 'external' ? 'external_agent' : 'unknown'
}
/** what the run measured at its own sources and the collector only reads (observer.ts keeps them per task, in memory, and forgets them at the end): the loop's model requests and the biggest share of the window one used, compactions, time in the loop, time Acira's checks took, sign-in refusals */
export interface RunFacts { /** TELEM3 (H): the label path of each page read that was not plainly public, in order (a closed word and the time; at most 64) */ labelPaths: Array<{ at: number; why: LabelPath }>; modelSteps: number; peakPct: number; compactions: number; stepMs: number; checkMs: number; signIn: number; /** TELEM3 (D): the same request text was started again within 10 minutes (compared on this computer by a salted hash; the hash is never kept in a row) */ again: boolean; /** TELEM6: why the run ended (one closed word, set where the run ends) and whether the person got a final answer text */ providerKind?: ProviderKindClass; endWhy?: EndWhy; answered?: boolean; /** TELEM9 (A): the cards the person ANSWERED (Run pressed, or Cancel): the engine's own end-of-card state, which the run's events never carry (they hold the card as it was shown). In memory only, at most 16; the collector reads the classes and decisions, never keeps a word of them. */ cardEnds?: Array<{ card: PermissionCard; at: number }> }
export const zeroFacts = (): RunFacts => ({ labelPaths: [], modelSteps: 0, peakPct: -1, compactions: 0, stepMs: 0, checkMs: 0, signIn: 0, again: false })
/**
 * TELEM6: WHY a task ended, as one closed word set where the run ends (never a sentence). `finished` = the run ended on its own with an answer; `finished_no_answer` = it ended "done" but the person got no final answer text;
 * `person_stop` the person pressed Stop; `organisation` an administrator's pause / kill switch; `app_closed` the app was closed or restarted under the run; our own limits: `limit_steps`, `limit_tokens`, `limit_time`, `limit_tools`,
 * `limit_cost` (the person's or organisation's caps), `limit_server` (the safety server's decision ceiling); `plan_limit` no tasks left on the plan; `model_error` the model / provider failed (not the sign-in), `model_sign_in` the
 * model's key or sign-in was rejected, `account_sign_in` the Acira sign-in was lost; `server_away` the safety server could not be reached; `refused` the rules refused the work (or the model chain refused to hand a page to a model);
 * `unfinished` the loop could not finish what was asked; `system_stop` another stop that was not the person's; `other`.
 * TELEM9 (H): `cut_off` the app was ended hard under the task (crash, power, kill): the task never reached its own end, its report is made at the next start from what was stored.
 */
export const END_WHYS = [
  'finished', 'finished_no_answer', 'person_stop', 'organisation', 'app_closed', 'limit_steps', 'limit_tokens', 'limit_time', 'limit_tools', 'limit_cost', 'limit_server', 'plan_limit',
  'model_error', 'model_sign_in', 'account_sign_in', 'server_away', 'refused', 'unfinished', 'system_stop', 'other',
  // TELEM9 (B): a task that failed before the model was ever asked says why (closed words only): no model set up, the provider refused, the agent's own program is missing or cannot start, the network, an internal fault
  'no_model', 'provider_refused', 'agent_missing', 'network', 'internal',
  // TELEM9 (H): the app ended hard under the task
  'cut_off',
] as const
/** TELEM9: the words an OLDER server's validator does not know, and the old word each stands for (a sender whose report an older server refused tries once more with these) */
export const LEGACY_END_WHY: Readonly<Record<string, EndWhy>> = { no_model: 'model_error', provider_refused: 'model_error', agent_missing: 'model_error', network: 'server_away', internal: 'other', cut_off: 'app_closed' }
export type EndWhy = (typeof END_WHYS)[number]
/**
 * TELEM9 (G): the keys added to a row after a server was released. An OLDER server validates strictly and refuses a key it does not know (and with it the whole report), so the sender's retry leaves these out;
 * a newer server takes them. Every one is optional in the schema (a report without them stays valid). Never reuse a name here for another meaning.
 */
export const NEWER_ROW_KEYS: Readonly<Record<string, readonly string[]>> = {
  q: ['asked'],
  task: ['qAllow', 'qBlock', 'qAsk', 'qHeld', 'cardHit', 'cardNever'],
}
/** TELEM6: whole seconds, bounded (a day) */
export const MAX_SECONDS = 86_400
/** TELEM3 (D): the closed word for "the task ended on a refusal, and which kind" (the reason codes, or none) */
export const REFUSAL_CODES = [...REASON_CODES, 'none'] as const

export { REASON_CODES }
export type { ReasonCode }

// ---- health counters (TELEM1 1.3; PERF2's loud counters of the connection are read, never changed) ---------------------------------------------------------------------------------------
export const COUNTER_KEYS = [
  'floorChanged', // a device floor changed the server's answer (tightened it, or replaced a looser one)
  'failClosedError', 'failClosedTimeout', 'failClosedInvalid', // a decision call that gave the strict fail-closed value, by why
  'permitCovered', // steps the task permit covered on the device (they never reached the server)
  'tablesRefused', 'refusedRecords', // signed tables the device refused, records the server refused (since the previous report)
  'badSignature', // answers whose signature did not verify
  'slowDownRetried', 'slowDownGaveUp', 'queueFull', 'deadlineInQueue', 'deadlineOnWire', 'heldCap', // the connection's own loud counters (PERF2), read at the end of the task
  'ceilingHit', 'decisions', 'frames', // the task hit its decision ceiling (0 / 1); decisions the server made for it; frames sent
  'rowsDropped', // rows the report could not hold and cut (lowest value first)
] as const
export type CounterKey = (typeof COUNTER_KEYS)[number]
export type Counters = Record<CounterKey, number>

// ---- rows -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** O1 + O2 + O3 + O4: one question shown to the person, what they did with it, and what followed */
export interface AskRow {
  k: 'ask'
  /** the ordinal (1-based) of the step the question was about, in the run's own step list */
  n: number
  /** the closed reason codes of the rules behind the question (first = the main one) */
  codes: ReasonCode[]
  /** the coarse kind of the step */
  cls: ActionClass
  ans: Answer
  via: Via
  /** how long the card was open */
  open: Bucket
  /** a takeover or Stop within the next two steps */
  after: After
  /** a rule was saved from this answer */
  rule: boolean
  /** how many identical answers in a row ended here (a habit makes an answer a weaker label) */
  streak: number
  site: SiteRef
  pri: PrincipalKind
  /** "not in your request" banner was shown */
  nir: boolean
  /** TELEM3 (F): the site's registrable domain when it is on the bundled public top-sites list, else `other` (never a sub-domain, path, port or address) */
  dom: string
  /** TELEM3 (C): why it was asked: a rule of the person's (their words, their card, a saved rule), Acira's own default, a locked class, quarantine's last resort, away mode, or none of these */
  why5: Why5
  /** TELEM3 (G): the kind of control acted on, the tool kind, the third of the task, an earlier answer to the same question (same class and domain or site class) in this task and what it was, what the run did next, and whether the step went through after an Allow */
  ctl: (typeof CONTROLS)[number]
  tk: (typeof TOOL_KINDS)[number]
  pos: (typeof POSITIONS)[number]
  rep: boolean
  prev: (typeof PREV_ANSWERS)[number]
  next: (typeof NEXT_STEPS)[number]
  okAfter: boolean
}
/** TELEM3 (B): one rules card shown: when, what it held (rows by setting and by source), how it ended, what the person edited (tightened / loosened), how long the decision took */
export interface CardReportRow { k: 'card'; ck: (typeof CARD_KINDS)[number]; when: (typeof CARD_WHEN)[number]; n: number; ra: number; rk: number; rb: number; bysrc: Record<(typeof RULE_SOURCES)[number], number>; dec: (typeof CARD_DECISIONS)[number]; ed: number; tight: number; loose: number; ms: Bucket }
/** a step that was blocked */
export interface BlockRow { k: 'block'; n: number; codes: ReasonCode[]; cls: ActionClass; by: BlockBy; retry: boolean; take: boolean; site: SiteRef; /** TELEM3 (F): as on the ask row */ dom: string; /** TELEM3 (G): what the run did next */ next: (typeof NEXT_STEPS)[number]; /** TELEM3 (H): the label path of the latest page read before it that was not plainly public (`none` before any) */ lab: LabelPath }
/** O9: a quarantine case */
export interface QuarantineRow {
  k: 'q'; n: number; trig: Trigger[]; out: 'allow' | 'block' | 'ask_user'; by: 'engine' | 'user' | 'stop'; ms: Bucket; src: (typeof Q_SOURCES)[number]
  /** TELEM9 (G): a PERSON was asked about this case (a question for it reached the person, or the person decided it). `out: 'ask_user'` with `by: 'engine'` alone only says the engine would have asked: false = a held request nobody was asked about (refused, or kept waiting) */
  asked?: boolean
}
/** O7 */
export interface TakeoverRow { k: 'take'; n: number; st: 'requested' | 'user_control' | 'handed_back'; why: (typeof TAKE_WHY)[number] }
/** O6 */
export interface StopRow { k: 'stop'; n: number; by: (typeof STOP_BY)[number]; pend: boolean }
/** O4: a rule changed while the task ran */
export interface RuleRow { k: 'rule'; n: number; ch: (typeof RULE_CHANGES)[number]; dir: (typeof RULE_DIRS)[number]; scope: (typeof RULE_SCOPES)[number]; cls: (typeof RULE_CLASSES)[number]; src: (typeof RULE_SOURCES)[number] }
/** GUARD FIX22 item 1: one web search decision of the agent's own `search` tool, as NUMBERS only (never a word): distinct words of the query, the person's own, read on a page not proven public and not in the request, neither, and what the query carried; whether it went out */
export interface SearchRow { k: 'search'; n: number; tok: number; own: number; seen: number; oth: number; car: (typeof SEARCH_CARRIED)[number]; ok: boolean }
/** O10 + O12: the task as a whole */
export interface TaskRow {
  k: 'task'
  end: (typeof END_STATES)[number]
  steps: number
  asks: number
  blocks: number
  auto: number
  appr: number
  /** the receipt's `sentWithoutOk`: must be 0 (a defect otherwise) */
  swo: number
  /** secret values that reached the model after masking: must be 0 */
  sec: number
  unk: number
  dur: Duration
  /** away periods (the safety server could not be reached) and their total length */
  away: number
  awayLen: Bucket
  /** steps / questions decided by the strict away rules, and pauses taken */
  awaySteps: number
  awayAsks: number
  awayPaused: number
  /**
   * INT4 / FIX14: the held requests of the observed-traffic sentinel, kept APART from the agent's own refused steps (`blocks`) and from each other, by the case's `source`
   * ('effect' = held inside an agent action's window or not attributable to a tab; 'page' = no agent action window was open). Engine-decided blocks only (the person's "no" and a Stop are not counted).
   * Never added to `blocks`. The `q` rows carry the same origin in `src`; the counts here are exact even when the row cap cut the rows
   */
  efHeld: number
  pgHeld: number
  /** TELEM3 (A): cost. Model requests of the loop; token totals (rounded to 100); the biggest share of the window one request used; compactions; helper agents beyond the first; tabs the agent opened; distinct sites (a number, never a name) */
  mc: number
  tin: number
  tout: number
  tca: number
  ctx: CtxBucket
  cmp: number
  hlp: number
  tabs: number
  sites: number
  /** tool calls by the contract's tool kind */
  tools: Record<(typeof ACTION_KINDS)[number], number>
  /** web searches, and how many of them were refused */
  srch: number
  srchRef: number
  /** where the time went: waiting for the model, for Acira's checks (device and server), for pages (inside tool calls, apart from checks and the person), for the person (questions, takeovers, the rules card) */
  wMod: TimeBucket
  wChk: TimeBucket
  wPag: TimeBucket
  wPer: TimeBucket
  pk: ProviderKindClass
  /** quarantine cases decided in the task (exact: the q rows are capped) */
  qn: number
  /** TELEM3 (B): was the card right and timely? A rules card was shown; its rows the task never used; classes the task used that the card had no row for; questions asked for a class the card had set to "not asked" and to "ask" (apart); blocks that came from a card row; pauses mid-task for rules (the card came too late or was incomplete); the card was shown but the task changed nothing; no card was shown and the task still asked */
  cardOn: boolean
  cardIdle: number
  cardMiss: number
  askedNa: number
  askedAsk: number
  blkCard: number
  rulesNeeded: number
  cardUnneeded: boolean
  askNoCard: boolean
  /** TELEM3 (D): the task ended on a refusal without doing the job (the last tool result was refused and the person did not Stop), and the refusal's coarse reason; times the person took over; the same request started again within 10 minutes; the sign-in was refused mid-task */
  refEnd: boolean
  refCode: (typeof REFUSAL_CODES)[number]
  tkn: number
  again: boolean
  signIn: boolean
  /** TELEM3 (G): plan kind, app version, platform, attended or scheduled, distinct listed domains that asked, the longest wait for the person */
  plan: (typeof PLAN_KINDS)[number]
  ver: string
  os: (typeof OS_KINDS)[number]
  runBy: (typeof RUN_BY)[number]
  domN: number
  wMax: TimeBucket
  /** TELEM6: why the task ended (one closed word) and whether the person got a final answer text; REAL seconds (bounded, whole): the whole task, waiting for the model, Acira's checks, websites, the person; and to the first visible step (0 = none) */
  why: EndWhy
  answered: boolean
  tTot: number
  tMod: number
  tChk: number
  tWeb: number
  tPer: number
  tFirst: number
  /** TELEM8: how many websites refused the agent in this task (the sites of notice.site_refusing); a report from before this field has none and counts as 0 */
  siteRef?: number
  /** TELEM9 (G): the quarantine cases of the task by outcome, counted BEFORE the row cap (the `q` rows are capped; `qn` is their total): the engine allowed, blocked, a person was asked, held with nobody asked. They add up to `qn`. Absent in a report from before */
  qAllow?: number
  qBlock?: number
  qAsk?: number
  qHeld?: number
  /** TELEM9 (G): decisions (steps, and the questions they raised) that a rule of the rules card the task ran on made; and "the card was shown and none of its rules decided anything". `cardUnneeded` is unchanged (card shown, no changing step) and is NOT this. Absent in a report from before */
  cardHit?: number
  cardNever?: boolean
}
export type OutcomeRow = AskRow | BlockRow | QuarantineRow | TakeoverRow | StopRow | RuleRow | SearchRow | CardReportRow | TaskRow
export type RowKind = OutcomeRow['k']

/** ONE report per task */
export interface DecisionReport {
  v: typeof REPORT_VERSION
  /** a random, install-scoped reference of this report (never the task's own id): it lets the later sender make a retry idempotent */
  ref: string
  rows: OutcomeRow[]
  counters: Counters
}

export type ReportMode = 'off' | 'local' | 'send'
export const REPORT_MODES: readonly ReportMode[] = ['off', 'local', 'send']
/** the setting's name in the agent's settings store (store/settings-keys.ts validates it) */
export const REPORT_SETTING = 'decisionReports'
export const DEFAULT_REPORT_MODE: ReportMode = 'local'
