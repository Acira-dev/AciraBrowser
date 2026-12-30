// SPDX-License-Identifier: AGPL-3.0-only
// THE choke point. Every tool call from the agent loop, workers, external MCP sessions and schedules passes through
// Dispatcher.dispatch; nothing else may call tool.run(). 12-security.md 2.1 pseudo-code + 21 1.1 quarantine stage.
//
//   a. run live + epoch captured; budget tick; stuck detector
//   b. scope (canUseTab, takeover lock, read-only attachment, "snapshot before next write")
//   c. facts = tool.facts(); classify          (facts come from CDP/main, never from model text)
//   d. base verdict (cross-profile: grant ceiling + profile rules)
//   e. rules gate (tier >= 2 needs an applied card or a saved website rule)
//   f. quarantine (triggers / unknown) -> final = max(base, quarantine), except a base Ask that came only from
//      class `unknown` may be cleared by the Allow Envelope
//   g. Block -> blocked_by_policy; Ask -> approvals (digest-bound, one-shot)
//   h. write lock (profileId, eTLD+1) for tier >= 2
//   i. SYNCHRONOUS final check (live && epoch unchanged), consume approval/clearance (CAS), ledger.markSent, then
//      tool.run() is *started* with no await in between  <- Stop epoch race closed here
//   j. outputs: scan -> recordRead -> envelope -> scrub; step event; post-action frame; delivery 'unknown' handling
//
// Missing facts never allow: a facts() failure or an unclassifiable action is refused/asked, never run.

import { sentOf } from './leaks'
import { PhaseClock } from './phase-clock'
import type {
  AciraTool,
  ActionClass,
  ActionFacts,
  ApprovalChoice,
  BrowserHost,
  ContentGuard,
  Decision,
  Delivery,
  DFacts,
  GrantOp,
  GrantStore,
  PolicyEngine,
  PolicyInput,
  ProfileRef,
  QDecision,
  QuarantineContext,
  Rect,
  StepEvent,
  TabId,
  ToolContext,
  ToolErr,
  ToolOk,
  ToolErrorCode,
  ToolResult,
  Trigger,
  Verdict,
} from '../contracts'
import type { FlightRecorder } from '../replay/recorder'
import type { ApprovalOutcome, Approvals, NewApproval } from './approvals'
import { nobodyToAsk, noteUnattendedOnce, UNATTENDED_HELP_MESSAGE, UNATTENDED_RULE } from './unattended'
import { coverFilledFields, measureTargetRect, revealTargetRect, trialCardFrame } from './approval-view'
import { buildDFacts, destinationNotNamedByUser, hostNamedByUser, inUserMessages } from './dfacts'
import { actionDigest } from './digest'
import type { Ledger } from './ledger'
import type { ProfileDirectory } from './profiles'
import type { ToolRegistry } from './registry'
import type { Run, TakeoverLock } from './run'
import { say, sayEnglish, type Say } from '../say'
import { verifyFailureEnglish } from '../vault/verify-say'
import { notDoneSay, stepSay, stepSummary, stepWhere } from './summary'
/** SEC-REAL-1 r2: the step's sentence: what it did, or (not carried out) what it would have done and why it did not. */
/** SEC-L2a2 (5a): path words that say a late body-less GET stores something (the shared GET lexicon covers delete / pay / send; these are the autosave verbs). Whole words only: "saved-searches" is a list. */
const LATE_GET_ACTS = /(?:^|[^a-z])(?:auto-?save|save|update|store|persist|sync|commit|publish|submit)(?:$|[^a-z])/
/** SEC-L2a2 (5a): what the agent typed or chose (bounded, kept in memory only): a late GET that carries it to another site is the agent's effect. */
/** R1-WEBLANG: a click on a link (or a button that has a destination) is a step whose effect is the page's own navigation to that address: the op carries it so the page's
 * navigation hop / server redirect of THIS click is that step ("one step, one question", like navigate / tabs), not a second, unrelated egress to judge on its own. */
const isLinkClick = (tool: string, f: ActionFacts): boolean => tool === 'act' && f.kind === 'click'
const typedOf = (f: ActionFacts): string | undefined => {
  const t = [f.text, ...(f.fields?.map((x) => x.text) ?? [])].filter((x): x is string => typeof x === 'string' && x.trim().length >= 4)
  return t.length ? t.join(' ').slice(0, 200) : undefined
}
/** GUARD RULES1: where the person's own rule that decided a step lives on the Rules page (the first of its rule ids the port knows), for the sentence of a blocked step */
const ruleWhereFor = (g: { rules: { ruleWhereOf?(id: string): 'general' | 'website' | 'element' | 'task' | undefined } }, ids: readonly string[] | undefined): 'general' | 'website' | 'element' | 'task' | undefined => {
  for (const id of ids ?? []) { const w = g.rules.ruleWhereOf?.(id); if (w) return w }
  return undefined
}
const sentenceOf = (facts: ActionFacts, notDone: Say | undefined): { summary: string; say: Say } => (notDone ? { summary: sayEnglish(notDone) || verifyFailureEnglish(notDone), say: notDone } : { summary: stepSummary(facts), say: stepSay(facts) })

import { PROMPT_PAUSE_TIMEOUT, Takeover, autoReturnNote, personHandedBackNote, personHoldsTab, waitPersonHold, waitPromptPause } from './takeover'
import { boundCall, boundResult, NETWORK_RESTART_NOTE, toolBoundMs } from './tool-bound'
import type { TabRegistry } from './tab-registry'
import type { AccountFactsResult, GateGuard, GateQuarantine, ProfileEvaluator, RulesPort } from './types'
import { allArgs, readableArgs, toolWords } from './connector-card'
import { refusalToSend } from '../mcp/connector-pins'
import { RATE_LIMIT_ANSWERS, refuseSite, REFUSAL_STATUSES } from './site-gate'

/** SHOP1: what the model may still do with a tab whose refusal page was not passed on: ask the person (request_user_help), manage tabs, or navigate the tab away */
const WITHHELD_TAB_TOOLS: ReadonlySet<string> = new Set(['request_user_help', 'tabs', 'navigate'])
import { anySignal, clip, canonicalJson, deliveryKeyOf, etldPlusOne, markShortened, originInLease, originOf, putShown, sanitizeValue, sha256Hex, shownValue, wholeText, withTimeout } from './util'
import { HIDDEN_CHARS_WARNING, HIDDEN_CODE, hasHidden, manySelectors, maskForCard } from './visible-text'
import { labelRead, sameRegistrable, twinAllowedFor, USER_SECRET_ORIGIN, type SiteFacts } from '../policy/labels'
import { TWIN_MAX_BYTES, twinAuditAddress, twinWorthStarting } from '../policy/twin'
import { normalizeLink } from '../policy/answer-items'
import { ownOrCommonWordsOnly } from '../policy/taint' // PLAN-ONE (security review PF-1): the person's own and common words ride a reply / a typing step
import { compareToTwin, informativeToken, linesInTwin, queryNumbers, readPagingOf, residueInQuery, resultWasCut, snapshotShareOf, TOLERANT_MAX_RESIDUE, TOLERANT_MIN_TOKENS, UNPROVEN_TWIN_MIN_COVERAGE, stripDiffGutters, stripReadSyntax, tolerantProof, tolerantTokens, unmarkTwin } from '../policy/twin-compare'
import { TWIN_TIMEOUT_MS } from '../policy/twin'
import { signedOutEvidence } from '../policy/signed-out'
import { addressesIn, planRowSiteOf, planRowSites, sendFactsOf } from './send-facts' // GUARD U12: the reading ships
import { sendCovered, sendCoveredWhy } from './send-plan' // GUARD U12: the decision (a cut device: guard/cut/send-plan.cut.ts reads the server's answer)
import type { SendFacts } from '../quarantine/page-choice'
import { inScope as urlInScope, matchOriginPattern, registrableDomain } from '../policy/urls'
import { downloadClassOfName, downloadClassRank, judgeDownload, type DownloadClass, type DownloadEventFacts, type DownloadJudgement } from '../policy/download-decision'
import { addressShape, downloadTypeOfUrl, foreignFrameOrigin, isSearchEngineUrl, looksLikeWordSlug, looksLikeWordSlugWithId, urlCarriesData } from '../policy/urls'
import { searchTermsParam, searchToolAddress, WEB_SEARCH_TOOL_SITE } from '../policy/search-endpoints'
import { sitesIn, webSearchForbidden } from '../policy/intent'
import { classesOf, classifyDetailed } from '../policy/classify'
import { orderLikeWhy, orderPlanAsk } from './order-like' // ORDER2 / ORDER4
import { type Cutoff, cutoffOf } from '../policy/cutoff' // CARD2 / FIX30
import { TIER_OF } from '../policy/tags/rules-types' // FIX30
import { AD_REFUSAL_HINT } from '../policy/ads'
import { argumentShape, withheldWhy } from '../policy/secret-target'
import { isSecretFacts } from './secret-inputs'
import { LockAbortedError, lockKey, type LockHandle, type WriteLocks } from './write-locks'
import { describeLimit, noticeLimitOnce } from './budget'
import { fenced } from './fence'
// WP-C: the quarantine trial (click under a full egress hold; approval/clearance guard the RELEASE). See src/quarantine/trial.ts.
import { TRIAL_KINDS, TrialRunner, trialEffectClass, trialReleaseChangesState, type TrialConfig, type TrialOutcome, type TrialRunInput } from '../quarantine/trial'
import { carriesPageText, deliverableStrings, heldEffectsValues, typedRide, typedStrings, typedStringsAnyLength } from '../quarantine/trial-facts'
import { decodeVariants } from '../quarantine/trial-leaks' // RISK1
import { hostLabelChars } from '../quarantine/host-shape'
import { isSearchTitle, ownWordsAddress, ownWordsText, searchAddress } from '../quarantine/own-words'
import { ownWordsAddressOnPlan, searchKeyParts } from '../quarantine/plan-own-words'
import { isShortenerHost, personGaveSite, vetPlanSites } from '../policy/plan-sites'
import { bareHomeAddress, unquietHostKind } from '../quarantine/bare-home'
import { searchQueryNumbers } from '../quarantine/egress-decision' // GUARD FIX22: the content-free numbers of a web search
import { type CanonicalArgs, PRESSED_UNREADABLE, ownSiteAddressCanonical, phraseCanonical, typedPiecesOf, type CanonicalSend, canonicalArgsOf, type CarriedKind, type EgressDecision, hardRefusalSentence, OWN_WORDS_CHAT_CAP, ownPhrasesOf, type PrivateSourceKind, refusalSentence, searchAddressCanonical, searchContentWords, searchQueryCanonical, searchWordsRefusalSentence, stateChangingVerbs, typedOwnWordsOnly, verbNamedByPerson, wordPieces } from '../quarantine/egress-decision'
import { ownTextOf, PASTED_SOURCE_LABEL, pastedMaterialIn } from './pasted'
import { ORDINARY_CLASSES } from '../quarantine/ordinary'
import { siteNamedByUser } from '../quarantine/d-facts'
import { isPlainGovReadAddress, isSensitiveHostForRecording, sensitiveCategoryOfUrl } from '../policy/sensitive-sites'
import { namedPathAddress, personNamedOrigins } from '../quarantine/named-path'
import { FLOOR_FAMILIES, flowIsNamed, foreignLabels, webSearchCovers } from '../policy/ask-model'
import { afterMarkRuleId, influenceRuleId, integritySiteOf, runMarked, siteMarked, type Influence, type MarkKind } from './integrity'
import { pageSearchOf } from '../policy/read-only-search'
import { allowanceOf, covers as formCovers, isPageChoice, type FormAllowance } from './form-allowance'
export { integritySiteOf } from './integrity'
import { FLOOR_CONNECTOR_FAMILIES } from '../mcp/tool-family'
// R101 W-EFFECTS: the effect guard (typing / choosing / keys / drags judged by what they do). See runtime/effect-guard.ts.
import { type TrialGuard } from '../quarantine/trial'
import { GRID_EDITOR_REASON, GUARD_KINDS, writeHeld, writeHeldBeyondEditorSave } from '../quarantine/effect-hints' // CUT2B: the collection half
import { isEditorOwnSave } from '../quarantine/acira-rules' // CUT2B: the release rule through the one door (a cut build: never an own save)
import { editorSaveByPermit } from '../guard/editor-saves' // FIX4 (CUT3.md 1): a cut build's answer: the task's permit lists the editor's site
import { delegatedChannelGap } from '../quarantine/open-channels'
import { EffectMemory, GUARD_WINDOW, decideHeld, heldAsClass, passiveOnlyHeld, planGuard, slowWindowFor, type GuardDecision, type GuardPlan } from './effect-guard'
import { INPUT_KINDS as KNOWN_INPUT_KINDS, knownFiles, knownFilesHeld, type KnownHeldResult, type KnownWhy } from './known-files'
import { sideEffectGetHints } from '../quarantine/trial-protocol'
/** W-EFFECTS row 12: how long after a typing / choosing / drag step a state-changing request the page sends by itself is still that step's effect. */
const LATE_EFFECT_MS = 20_000

/**
 * B10: the form on the card: the one-line summary (material.ts: the first 20 fields, 120 characters each, 400 in all) and, when that leaves anything out, `formAll`: every field
 * the page holds, whole, one per line, for the card's "Show all". The approval is bound to every field in full (material.ts bodySha), so the person can read every field.
 */
function cardForm(values: Record<string, string | number | boolean>, summary: string, fields: ReadonlyArray<{ label: string; value: string }>, scrub: (t: string) => string): void {
  values.form = shownValue(maskForCard(summary, scrub), 400)
  const lines = fields.map((f) => {
    if (f.label === '(form not read in full)') {
      markShortened(values, 'form') // its value is a one-off nonce that only keeps the card from binding it: not shown
      return f.label
    }
    return `${shownValue(maskForCard(f.label, scrub))}: ${shownValue(maskForCard(f.value, scrub))}`
  })
  if (lines.length && lines.join(', ') !== values.form) values.formAll = lines.join('\n')
}

/** The longest statement of an outside agent the card carries; a longer one is noted as shortened and the card offers no Allow. */
const MAX_CARD_TASK_CHARS = 20_000

/** The card values that hold what a step types, sends, names or deletes. */
const CARD_CONTENT_KEYS = ['text', 'fieldList', 'argAll', 'argList', 'args', 'items', 'itemsAll','recipient', 'message', 'messageEnd', 'messageAll', 'form', 'formAll', 'object', 'files']

/** B6: does anything the step types, sends, names or deletes hold a character the person cannot see? Looked for in the RAW facts (a masked value hides it too) and in the codes the card's own values show. */
function carriesHidden(values: Record<string, string | number | boolean>, facts: ActionFacts, material: MaterialFacts, page: PageMaterial | undefined, body: string | undefined): boolean {
  const raw = [
    facts.text,
    ...(facts.fields?.map((f) => f.text) ?? []),
    facts.connector?.args,
    facts.externalTask,
    body,
    ...(facts.files?.map((f) => f.split(/[\\/]/).pop() ?? '') ?? []),
    ...(page?.form?.fields.flatMap((f) => [f.label, f.value]) ?? []),
    ...material.recipients,
    ...(material.object?.items ?? []),
  ]
  if (raw.some((t) => typeof t === 'string' && hasHidden(t))) return true
  if (manySelectors((facts.fields ?? []).map((f) => f.text).join('\n'))) return true
  return CARD_CONTENT_KEYS.some((k) => HIDDEN_CODE.test(String(values[k] ?? '')))
}

/**
 * R101 CARD (founder: "I got answering fatigue from the first prompt"): what the agent just did is a SEARCH typed into a search box (a field the page itself calls a search box), or an "Add to cart" press.
 * The page's own background requests to ITS OWN site that follow (typeahead, telemetry beacons, the cart's own update call) are not a second action of the agent: they never raise a question on their own.
 * A request to another site, one that carries what the agent typed or read (the classifier's taint and exfil rules), a payment, a message or a deletion are judged exactly as before.
 */
// R101 CARD2: quietContext lives with the rest of the page-own-request decision (quarantine/own-request.ts) so the quarantine gate and the dispatcher read the very same definition.
export { quietContext }
/**
 * R101 CARD2 (real eBay / Newegg / a Shopify store on the way to a checkout page: a sort link, a size button, a Search button were each followed by the page's own background call and asked): a plain CLICK the engine allowed
 * (a button, a link, an add to the basket; never a typed input, whose late submits the effect guard still judges) makes the page's own scripted calls that follow, for a short while, "the click's own": same site, or another
 * domain of the same company when every fact on the request is clean (quarantine/own-request.ts). Payment, send, delete, account, subscribe and every other class of click are not here, and anything with a leak fact is
 * held exactly as before.
 */
const PLAIN_CLICK_CLASSES: ReadonlySet<string> = new Set(['click', 'cart_add', 'navigate'])
/**
 * R101 ENGINE12 (R2): the SITE a step lands on: the site of the frame its target lives in when that frame belongs to another site than the top page, else the page's own site.
 * Every site-based decision about "where the action lands" (ask gate, clearance, the typing rule, a learned answer) reads this; the top page's site is still `etldPlusOne(facts.url)`.
 */
/** R101 finisha (item 4): an address that is not a committed web document: a network error page (chrome-error:), about:blank, any non-http(s) scheme, or the agent's own inert holding page. */
export function documentNeverCommitted(url: string): boolean {
  const u = url.trim()
  // R101 finishc (REVIEW8 NL-1): ONLY about:blank, a chrome-error document, chrome:// pages and the agent's own holding page are "never loaded". A blob: / filesystem: / data: document is CONTENT (a statement
  // preview, a generated report): it takes the label of the page that created it when that is known (noteSiteFacts), else it stays unproven. Another scheme is no web page, but is not claimed to be empty.
  if (/^(?:about:|chrome-error:|chrome:|chrome-untrusted:|devtools:)/i.test(u)) return true
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/acira-agent-inert(?:[?#]|$)/i.test(u)
}

export function actedSiteOf(facts: { url?: string; origin?: string; target?: { frameUrl?: string } }): string {
  const foreign = foreignFrameOrigin(facts.origin ?? originOf(facts.url), facts.target?.frameUrl)
  if (foreign) return etldPlusOne(foreign)
  return etldPlusOne(facts.url ?? '') || etldPlusOne(facts.origin ?? '')
}
/** R101 CARD3: kinds that put something into a tab (a key press only when it is not a pure navigation key). */
/** R101 REGFIX-A (R2): how many pieces of allowed input are kept per tab (a sheet of a few hundred cells; the oldest fall out first). */
const MAX_ALLOWED_INPUT = 800
/** FIX23: the steps that are only a CHOICE among options the page itself offers (a select, a check box): they put nothing the agent wrote into the tab. */
const TAB_CHOICE_KINDS: ReadonlySet<string> = new Set(['select', 'check', 'uncheck'])
const TAB_WRITING_KINDS: ReadonlySet<string> =new Set(['type', 'fill', 'select', 'check', 'uncheck', 'press', 'drag', 'upload', 'vault_fill'])
/** R101 SECFIX3 (B1): does this step hand text (a typed value, a field, a prompt answer, a name) or a file to the page it acts on, whatever its kind is called? Empty strings carry nothing. */
function handsTextToPage(f: ActionFacts): boolean {
  if (typeof f.text === 'string' && f.text.length > 0) return true
  if (f.fields?.some((x) => typeof x.text === 'string' && x.text.length > 0)) return true
  return (f.files?.length ?? 0) > 0
}
const DECISION_RANK: Record<Decision, number> = { allow: 0, ask: 1, block: 2 }
/** W-EFFECTS: what an input turned out to make the page do, for the model's result text. */
const EFFECT_WORDS: Partial<Record<string, string>> = {
  submit_form: 'submit a form', send_message: 'send a message', purchase: 'pay', delete: 'delete something', account_change: 'change an account setting', nav_with_data: 'send data in a web address',
}
/** W-EFFECTS: the plan row of the class an input turned out to be, never looser than the input's own verdict (no policy method => ask). */
function stricterAs(own: Verdict, as: Verdict | undefined, cls: ActionClass): Verdict {
  const v: Verdict = as ?? { ...withRule(own, 'effect.no_policy'), decision: 'ask', actionClass: cls, reasonTpl: 'why.effect.held', locked: false }
  return DECISION_RANK[own.decision] > DECISION_RANK[v.decision] ? { ...own, actionClass: cls } : v
}
// S2 (approval integrity): material facts, the effect journal, egress budget, grouped approvals. See .scratch/builders/S2.md.
import { approvalDigest, describeChanges, diffMaterial, formSummary, materialOf, type MaterialContext, type MaterialFacts, operationKey, type PageMaterial, typedFormDestination, withClickDestination } from './material'
import { clockOf, effectKey, type EffectJournal, type EffectRow, JOURNALED_CLASSES, SAME_RUN_REPEAT_CLASSES } from './effects'
import { DEFAULT_APPROVAL_EXPIRY_MS, MAX_EDIT_CHARS, type MsSetting, resolveMs } from './approvals'
import { MODEL_MSG, PRIVATE_HINT_LEAD } from './model-messages'
import { domainToASCII, domainToUnicode } from 'node:url'
import { isPrivateNetworkUrl, privateResolvedHosts } from '../policy/egress'
import { hiddenRecipientAsk, pageChoiceAsk } from '../policy/page-extras'
import { appSite, CONNECTOR_CATALOGUE_ORIGIN, isAcirasOwnLock } from '../policy/ask-model'
import { createHmac, randomBytes } from 'node:crypto'
import { explainTripwires } from '../policy/tripwire'
import type { ConnectedApp } from '../mcp/tool-family'
import { SeenNames, itemsOf } from './connector-items'
import { OBJECT_NAME_CHARS } from '../cdp/object-read'
import { pageGetShape, pageRequestShape, quietContext, searchTextsAreOwn, shortOwnSearchWord, typedTextUnsafeForPassive } from '../quarantine/own-request'
import { coverageWhy, pageChoiceNav, storageKinds } from './page-choice-nav' // SORT1
import { classifyTargetName, tokenize } from '../quarantine/target-lexicon' // SORT1; agent review round 2: + tokenize
import { onlyInertCrossSiteGets, typingHeldKinds, typingTrafficFeaturesOf } from '../quarantine/typing-traffic'
import { AskGate, addressValues, labelsWith, type LabelFn } from './ask-gate'
import type { DecisionClient, EgressHard } from '../guard'
import { answeredVia, egressVia, stepVia, stepViaPermit, typingTrafficVia } from '../guard/calls'
import { DECISION_TIMEOUT_MS, STEP_BUDGET_FACTOR, withStepBudget } from '../guard/call' // FIX5 (item 4, 1f)
import { currentTask, runInTask } from '../guard/task-context'
import { countsAsExecuted } from './executed-steps' // CREDIT5
import { awayAsk, onlyAwayRules, lowerAfterYes, noteStepAnswered, noteStepApproved, noteStepDigest, noteStepId, noteStepPriced, runInStep, serverCallsOfStep, stepId, stepPriced, asRecheck, asRecheckOf } from '../guard/step-answer' // FIX12, FIX18
const inStepScope = new WeakSet<object>() // FIX12: the dispatches already inside their step scope
import { GUARD_CUT } from '../guard/cut/flag' // CUT5
import { baseName, downloadFactsOf, downloadWhyTplOfName } from '../policy/download-facts' // CUT5
import type { StepCollected } from '../policy/engine-core' // CUT2A
/** SEAM3: the device collector of the step record (policy/engine.ts `stepCollect`) */
type StepCollect = (i: PolicyInput, asClass?: ActionClass) => StepCollected
import { refreshSyncLimits, refreshSyncTables } from '../guard/sync-tables'
import { stepNotChecked } from '../guard/step-failure'
import { carryHold, holdOf, personFloorHeld, personHoldQuestion, personHoldShadow } from '../guard/person-floor' // GUARD FLOOR1
import { egressCodeIs, hasRuleCode, hasSavedRule, isDefaultOnly, isOnlyCode, isPlainPlanMiss, isPlanMiss, isPlanMissSensitive, isStructuralOnly, ownAnswerIds } from '../guard/gate-reasons' // FIX5: the gate reads reason CODES (a cut build ships no id table)
import { mergeRules, withRule } from '../guard/rule-edits' // FIX5: the id edits of the gate keep the codes of the ids in step
import { type LearnCandidate, type LearnedAnswers, learnCandidateOf, noteLearnable } from './learned-answers' // CUT4: noteLearnable
import type { ProfileId, QTrialDecision, TrialRawFacts } from '../contracts'
import type { AskFacts } from '../policy/ask-model'
import { isNumberFieldTarget, isQuantityTarget, numberNotGiven, quantityWithinTask, strictAmountShape } from '../policy/quantity'

import { looksLikeSecretValue } from '../policy/redaction'
import { secretShapedPieces, urlCarriesOnlyKeyShape } from '../policy/page-link-key' // EFF-U5 (D5)
import { embeddedSite, unwrapRedirect } from '../policy/redirect' // EFF-U5 (D5); RISK1: + unwrapRedirect
import { nearMissLink, REDIRECT_STYLE } from './link-near-miss' // SEEN2; RISK1: + REDIRECT_STYLE
import { droppedNamesACommand, idLinkFor, otherPieces, tokenLikeValue } from './link-by-id' // IDLINK1
import { secretShapedBodyValue } from '../quarantine/click-effect-facts' // CUT2B: the collector, not the table
import { formBodyOf, shownMessage } from './send-message'
export interface AllowedInput { site: string; text: string }
/** R101 ENGINE8H: the whole text a step typed into a tab (up to 20000 characters; the delivery record above cuts at 400 and leaves out what looks like a secret): shown masked on the Send question and bound by its digest. `ref` = the delivery entry of the same step, so a step that never ran takes it back. */
interface TypedBody { site: string; text: string; ref?: AllowedInput }
import { isOtpEntry } from '../policy/otp'
import { siteInUserRequest } from '../policy/provenance'
import { amountEchoOf } from '../policy/amount-echo'
import type { AmountFact } from '../policy/amount'
import { rememberRefusal } from '../policy/p2'
import { AnswerProvenance, afterTextOfDiff } from './answer-inspector'
import { loginFillOf, savedLoginTo } from './saved-login'
import { withinReviewed } from '../policy/review-prefs'
// R101 W-GAPS-B: per-task effect limits, dangerous sequences, the sign-in limit, where page content goes (runtime/task-guards.ts; the call sites below are thin)
import { GUARD_MSG, type Pause, type TaskGuards } from './task-guards'
import { isSignInAttempt, signInSiteOf } from './sign-in-limit'
import { flowDetail } from '../enterprise/masker'
import { LoopBreaker } from './loop-breaker'
import { LoopGuards, ToolGuards, stableResultText } from './loop-guards'
import { debtOfTimeline, timelineOf } from './step-verdicts'
import { isSpillable, previewParts, spillNote, SPILL_THRESHOLD_CHARS, type OutputSpill } from './output-spill'
import { mailCodesEnabled, noteCodeAsked } from '../vault/mail-code/state'
import { limitKeyOf, type StartedEffect } from './effect-limits'
import { addSpent, CAP_CLASSES, capLabel, overLimitHint } from '../policy/task-cap' // GUARD RULES2
import { type ContentAnswer, type ContentReader, siteKeyOf as contentSiteKey, WITHHELD_DERIVED_FOR_MODEL } from './content-gate'
import { closeOwnTabVerdict, contentSiteOfOpenAnswer } from './scope-merge'
import { NAV_ONLY_KEYS } from '../policy/control-reading' // GUARD SRV3: the same table the step reader's rules use
import { noteLabelPath } from '../guard/telemetry/observer' // TELEM3 (H): the label path of a page read that was not plainly public
/** FIX-1 (GAPC-A1): quarantine asks that carry no danger signal of their own (no tripwire, injection, cross-site flow or failed check): the engine could not confirm the step. */
const SOFT_QUARANTINE_ASKS: ReadonlySet<string> = new Set(['c1.facts_conflict', 'c1.no_rule', 'c1.low_confidence', 'c1.unknown_field'])
/** R101 ENGINE8E (D3): consequential classes whose own base Ask is the floor question (send, submit, post, pay, delete). */
const FLOOR_QUESTION_CLASSES: ReadonlySet<string> = new Set(['send_message', 'submit_form', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete'])
/**
 * R101 ENGINE8E (D3): the HARD facts (deterministic, measured by trusted code; never an investigator's opinion). Any one keeps a quarantine block a block: a destination outside the answered plan or a
 * new site (look-alike / forged destination), a form posting elsewhere than its page, a secret field, text from another site, an injection tripwire, hidden text, the wrong account / another
 * profile, an amount not in the person's words (changed amount), a recipient changed or added after the first read (or typed by the model), a recipient list that could not be read to the end
 * (hidden recipients), page-selected paid extras, an unknown / risky download or upload.
 */
function hardFactOf(d: DFacts | undefined): string | null {
  if (!d) return 'no_facts'
  if (d.in_task_scope !== true) return 'outside_plan'
  if (d.is_new_origin === true) return 'new_origin'
  if (d.form_destination_matches_page === false) return 'form_elsewhere'
  if (d.has_password_field || d.has_card_field || d.has_otp_field) return 'secret_field'
  if (d.taint_hit) return 'marked_source'
  if (d.tripwire_hits > 0) return 'tripwire'
  if (d.hidden_text_hits > 0) return 'hidden_text'
  if (d.wrong_account || d.tab_profile_id !== d.home_profile_id) return 'account'
  if (d.amount_in_user_msg === false) return 'amount'
  if (d.recipient_unvouched === true) return 'recipient_changed'
  if (d.recipients_unknown === true) return 'recipients_hidden'
  if ((d.page_extras?.length ?? 0) > 0) return 'page_extras'
  if (d.download_class !== 'none' || d.upload_path_class !== 'none') return 'file'
  return null
}

export interface DispatchCall {
  tool: string
  args: unknown
  runId?: string
  workerId: string
  signal: AbortSignal
  /** The model's tool call id (B): lets the runtime tie a call to its streamed input. */
  toolCallId?: string
  /** One step of an act.steps batch: each step is still an ordinary, individually gated call. index is 1-based. */
  batch?: { id: string; index: number; total: number; purpose?: string; /** S2 (AP-8): later ref-addressed click steps (tools/batch.ts BatchMeta.peers). */ peers?: Array<Record<string, unknown>>; /** SPEED5 LIGHT: a field entry that is not the last action of its batch (tools/batch.ts). */ light?: boolean }
  /** G2 (SC-02): an external agent's own statement of its task. UNTRUSTED provenance: card text and investigator context only, never the user's words. */
  externalTask?: string
  /** R101 FIX-2: a read the ENGINE makes of a tab for its own purpose (approval view, an opened tab's page, a helper's brief): it never moves the worker's current tab. */
  internal?: boolean
  /** EFF-U10: one page of a walk the engine makes itself (extract over several addresses): the navigation does not hold for a busy network beyond a short bound. */
  quickSettle?: boolean
}

export interface GateDeps {
  host: BrowserHost
  policy: PolicyEngine
  profileEvaluator?: ProfileEvaluator
  guard: GateGuard
  quarantine: GateQuarantine
  grants: GrantStore
  rules: RulesPort
  approvals: Approvals
  /** RULED 25 Dec 2026 (R2): stops a run nobody watches at a step that needs the person ("needs you"). Absent (a stub) = the step is refused and the run goes on, as before. */
  needsPerson?(run: Run, /** RULED 25 Dec 2026 (review round, finding 11): the step was held only because the safety server is away */ noCheck?: boolean): void
  ledger: Ledger
  recorder: Pick<FlightRecorder, 'frame'> & Partial<Pick<FlightRecorder, 'latestSeq'>>
  locks: WriteLocks
  tabs: TabRegistry
  profiles: ProfileDirectory
  registry: ToolRegistry
  now(): number
  /** V: frames/screenshots are withheld for this tab's document. */
  isCaptureWithheld?(tabId: TabId): boolean
  /** R101 CARD7: the apps connected right now (names the person's words are matched against; whether each is Checked by Acira; which kinds of tool it has). */
  connectedApps?(): ConnectedApp[]
  /** MCP approvals expire after this long (default 10 min). */
  mcpApprovalMs?: number
  /** EXEC3: where a long connector / extraction result goes instead of the context (runtime/output-spill.ts). Absent = such results stay in the context as before. */
  spill?: OutputSpill
  /** E's account hooks (grant scope, worker binding). */
  accountHooks?: import('./types').AccountHooks
  /** ENT3 (control 4): placeholders in what the agent types are put back as the real values here, and only here (after the arguments are checked, before the rule lattice sees the step). */
  placeholders?: import('./types').PlaceholderResolver
  /** Human help (CAPTCHA / login wall / 2FA) is raised automatically from tool results; needs the takeover service. */
  getTakeover?(): import('./takeover').Takeover
  /** R101 NETRECOVER: the pause after Chromium's network service restarted: no call starts while it is held (runtime/network-hold.ts). */
  networkHold?: import('./network-hold').NetworkHold
  /** HB1: how long a call waits for a person who took its tab (default PERSON_HOLD_LIMIT_MS). */
  personHoldLimitMs?: number
  /** R101 NETRECOVER fix 1: the shell's proof, run again at the door while the last one stays failed. */
  proveNetwork?(): Promise<boolean>
  detectLoginWall?(ctx: ToolContext, tabId: TabId): Promise<{ detected: boolean; kind: string } | undefined>
  /** E: acting account hash / wrong_account for a tab. PRO-2: `acting` (masked, from the page) labels steps and cards; `mismatch` = the page is signed in as another account than the one named: a locked human question before a write. */
  accountFacts?(i: { runId: string; tabId: TabId; profileId: string; url?: string }): AccountFactsResult | undefined
  /** R101 SEC2: what the browser can say about a document at read time (see RuntimeDeps.siteFacts). */
  siteFacts?(i: { runId: string; tabId: TabId; profileId: string; url: string; before?: boolean; beforeOpen?: boolean }): Promise<SiteFacts | undefined>
  /** FIX-4: reads the page's own account signals right before an action (see RuntimeDeps.refreshAccount). */
  refreshAccount?(i: { runId: string; workerId: string; tabId: TabId; profileId: string; url?: string }, signal: AbortSignal): Promise<void>
  /** C: purchase amount for an amount-limited rule (only called when the engine wants it). */
  amountFor?(input: PolicyInput, ctx: ToolContext): Promise<number | null | undefined | { minor: number; currency: string | null }>
  /** PAY1: the same reading with its state (`read` with value and currency, `unreadable`, `ambiguous`); preferred over `amountFor` when present. */
  amountFactFor?(input: PolicyInput, ctx: ToolContext): Promise<AmountFact | undefined>
  /** The runtime raises the task card itself when a write needs one and the model did not ask (see RuntimeDeps.autoRulesCard). */
  autoRulesCard?(i: import('./types').AutoRulesCardInput): Promise<void>
  /** The order total as the card shows it ("$12.99"), read from the page; asked for every purchase / subscribe / transfer question. */
  amountDisplay?(facts: ActionFacts, ctx: ToolContext, pageText?: string): Promise<string | undefined>
  /** S2 (AP-2): recipients + the masked whole-form summary around the target, read from the page (compose.ts: CDP). */
  materialFor?(facts: ActionFacts, ctx: ToolContext): Promise<PageMaterial | undefined>
  /** R101 receipt: the clicked control submits the form that holds the fields the vault filled, and they still hold a value (compose.ts: CDP). Absent or unsure = no. */
  loginFormSame?(facts: ActionFacts, fields: ReadonlyArray<{ backendNodeId: number; frameId?: string }>, ctx: ToolContext): Promise<boolean>
  /** S2 (AP-3): persistent effect journal; absent = only the in-run protections. */
  effects?: EffectJournal
  /** R101 LEARN: the person's learned answers (runtime/learned-answers.ts); absent = nothing is learned or used. */
  learned?: LearnedAnswers
  /** SEAM1: the guard's decisions (guard/decision-client.ts). Absent = the local client (today's pure functions). A client that fails = the person is asked. */
  decisions?: DecisionClient
  /** SEAM1: how long a decision may take before the question is asked (default 8 s). */
  decisionTimeoutMs?: number
  /** S2: every pending question expires after this long (default 10 min; NG-6: read at ask time, Settings 5 / 10 / 30 min); MCP keeps mcpApprovalMs. 0 = never. */
  approvalExpiryMs?: MsSetting
  /** S2 (SC-05): per-run, per-destination budget of model-composed URL characters to sites the person did not name. */
  egressBudget?: { softChars: number; hardChars: number }
  /** S2 (AP-8): how long a locked Ask waits for siblings of the same kind on the same site to share one card (default 150 ms). */
  groupWindowMs?: number
  /** WP-C: quarantine trial tuning / kill switch (RuntimeSettings.quarantineTrial). */
  trialConfig?: Partial<TrialConfig>
  /** R101 W-GAPS-B: the guards that look at a task as a whole (limits per task, dangerous pairs, the sign-in limit, where page content goes). Absent = none of them. */
  taskGuards?: TaskGuards
  /** R101 W-GAPS-B: who reads this call's pages: a model on this computer, a model in the cloud, or an outside / hosted agent. */
  contentReader?(run: Run, workerId: string): Promise<ContentReader | undefined>
  /** R101 W-GAPS-B: "Use a local model" for this task (switches the run's model from its next turn); true when it did. */
  useLocalModel?(run: Run): Promise<boolean>
  /** R101 W-GAPS-B: a model on this computer is connected (the question offers "Use a local model" only then). */
  localModelAvailable?(): boolean
  onError?(where: string, error: unknown): void
}

/** SEC-REAL-1: refusals of the same operation in a run before it is refused without a new card (a "no" is not a rule: the next attempt asks once more). */
// R101 CARD12 (real run own16, ws-cleanup-bin): ONE "no" is enough. The same operation (tool, control, page, and for a delete the item(s) it applies to) tried again in the run is refused without a new card and the
// model is told plainly; another item, another control or another kind of action is a new question; the person's next message in the run re-opens it (run-manager clears the memory; never an automatic allow).
export const MAX_DENIALS_PER_OP = 1
/**
 * R101 CARD14: an outside agent (MCP) has no "new message" that re-opens a refusal: the person talks to it in ANOTHER app, which Acira never sees, so a silent, permanent "no" would be a dead end
 * (the person says "yes, do it" to the agent and nothing ever asks again). For an outside agent the guard stays at the SEC-REAL-1 value (two refusals), as before CARD12. Asking again is never an allow.
 */
export const MAX_DENIALS_PER_OP_EXTERNAL = 2
function maxDenialsFor(run: { principal: { kind: string } }): number {
  return run.principal.kind === 'mcp' ? MAX_DENIALS_PER_OP_EXTERNAL : MAX_DENIALS_PER_OP
}
/** SEC-REAL-1 r4: questions since the person last wrote before the run pauses on one "keeps asking: continue or stop?" question. */
export const ASK_BUDGET = 4
/** SEC-REAL-1 r2: what the model is told about a tab that connected to the private network. */
/** LOCAL1: a local page in a run nobody can answer (a skill, a schedule, an outside app): the rule is the only way. */
/** REVIEW U10: the rule id on a step a scheduled run did not do because it needed the person's OK (scheduler history counts these). */
export { UNATTENDED_RULE }
/** REVIEW U10: what the model is told about such a step. */
export const UNATTENDED_ASK_MESSAGE = "This task runs on a schedule with nobody to ask, and this step needs the person's OK, so it was NOT done (a scheduled task never waits for an answer). Do not retry it or try another way to do it. Finish what you can without it, then say plainly in your answer which step was not done and that the person can run this task from a chat, where Acira asks them."
/** REVIEW U8: a change asked about only because Acira's safety server is away, in a run with nobody to ask. */
export const AWAY_UNATTENDED_MESSAGE = "Acira's safety checks cannot be reached right now and this task runs without anyone to ask, so this step that changes something was NOT done. Reading pages goes on. Do not retry this change; finish what you can by reading, and say plainly in your answer which change was not made and that it can be run again later."
export const LOCAL_NEEDS_RULE_MESSAGE = 'This tab is on a page on this computer or the local network, and this task runs without anyone to ask. Acira did not read it. A rule for this site in Rules (Reach local or private network addresses: Allow) is needed first; tell the person in one plain sentence.'

/** REVIEW (review X1): the model's sentence when the agent's own open of an address on this computer or the local network is refused by the floor: what was refused and why, with no rule or template ids. The rule itself is unchanged. */
export const PRIVATE_ADDRESS_REFUSED = 'Acira did not open this address: it is on this computer or the local network, and Acira only opens those when the person allows that address in Rules (Reach local or private network addresses). Nothing was sent. Do not retry or work around it. Tell the person in one plain sentence what was not opened, and that they can allow the address in Rules or open the page in a tab themselves and share that tab with the task.'

export const PRIVATE_TAB_MESSAGE = 'This page connected to an address on the private network (this computer or the local network), which Acira never lets the agent use unless the person allowed that site in their rules. Nothing from it was read. Go to a public page in this tab or open a new tab, and tell the person if the task needs that local site.'

/** S2 (SC-05): defaults for the egress budget. A soft hit asks the person (one-shot), a hard hit blocks. */
export const DEFAULT_EGRESS_BUDGET = { softChars: 400, hardChars: 4000 }
/** S2 (AP-2): how many times a card is shown again because the page changed after the answer before the model is told to re-check. */
const MAX_MATERIAL_REASKS = 2
/** S2 (AP-8): classes never grouped onto one card (money, secrets, account access). */
const NEVER_GROUP: ReadonlySet<string> = new Set(['purchase', 'subscribe', 'legal_assent', 'transfer', 'card_fill', 'credential_fill', 'mail_code_fill', 'credential_entry', 'payment_entry', 'oauth_consent', 'account_switch', 'unknown'])
const MAX_GROUP_ITEMS = 25

/** S2 (AP-8): siblings collected for one grouped card. */
interface GroupCollector {
  members: Array<{ digest: string; label: string }>
  outcome: Promise<ApprovalOutcome | undefined>
}

/** Per-run egress counters and URLs seen in page text (SC-05). Kept here (not on Run) so run.ts stays untouched. */
interface EgressState {
  chars: Map<string, number>
  seen: Set<string>
  /** R101 R5: the sites (integrity keys) whose pages showed each address (an address no record names counts as from an unknown source once a mark exists). */
  from: Map<string, Set<string>>
  /** SEEN2: per worker, the addresses ITS OWN reads showed (byte for byte, never from an input tab) with the site (integrity key) of the page that showed them: the only candidates of a near miss. */
  workerLinks?: Map<string, Map<string, string>>
  /** SEC-R27: per worker, the subset of its read addresses that a result of ITS OWN call printed (never one only an internal read, such as an extract walk's, showed): the only links a pointer or an id link may repeat to the model. */
  workerPrinted?: Map<string, Set<string>>
  /** R101 CARD16: tabs the agent typed text into that is not only the person's own words: what such a page shows afterwards is not "a link read before" (see noteAgentInput). */
  inputTabs: Set<string>
  /** R101 CARD17: tabs the agent put ANY input into (typed, filled, selected, pressed, uploaded; own words included). A page read before that is read in its native state; after it, not. */
  touchedTabs: Set<string>
  /** R101 ENGINE3 rule 6 (i): distinct shown links to never-visited sites this run opened while it held private data (cap SHOWN_LINK_RUN_CAP) */
  shownOpens?: Set<string>
  /**
   * RISK1: per tab, the EXACT origins (scheme, host, port) the agent typed text into that is not only the person's own words ('?' = a page whose origin is not known, '!' = something a site must never get back in a
   * link: a secret, a saved login or card, a file, a paste). One origin and no mark = every text typed into the tab went to that one site.
   */
  inputOrigins?: Map<string, Set<string>>
  /** RISK1: an address a page showed AFTER such typing -> the tab it was read in and the exact origin of the page that showed it ('' = unknown). Kept apart from `seen`: it is decided at use (afterInputCheck). */
  afterInputLinks?: Map<string, Array<{ tab: string; origin: string }>>
  /** RISK1: every text the agent typed in this run (what a link opened afterwards must not carry); 'x' = the list was full or unreadable (typedRide then answers "carries" for everything). */
  typedTexts?: string[]
  /** RISK1: of those, the texts that are not only the person's own words (what the agent composed or took from another page); checked in their split form too (hyphens, underscores, punctuation as spaces) and decoded. */
  carriedTexts?: string[]
  /**
   * RISK1 (the team's second route): per exact origin, the words that ARRIVED there inside an address the agent opened on it (a query value, a path segment) when that address was not one a page showed: the site
   * got them without any typing. Treated like typed text by afterInputCheck. Own words and structural words are not kept.
   */
  arrivedBy?: Map<string, string[]>
}

/** RISK1: the keys that paste what the clipboard holds */
const PASTE_KEYS = /(?:^|[+\s])(?:ctrl|control|cmd|command|meta|super)\s*\+\s*(?:shift\s*\+\s*)?v\b|shift\s*\+\s*insert/i
const MAX_TYPED_TEXTS = 200

/** RISK1: the exact origin (scheme, lower-case host, port) of a web address; '' for anything else. */
function exactOriginOf(raw: string | undefined): string {
  try {
    const u = new URL(raw ?? '')
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : ''
  } catch {
    return ''
  }
}

/** R101 CARD17: actions that put input into a page (text, a key, a choice, a file, a vault value). */
const INPUT_KINDS: ReadonlySet<string> = new Set(['type', 'fill', 'select', 'press', 'check', 'uncheck', 'upload', 'vault_fill', 'drag'])
/** R101 CARD17: tool results that are the text of a page (not a tab list, a search listing or a connector answer). */
const NATIVE_READ_KINDS: ReadonlySet<string> = new Set(['snapshot', 'read', 'grep', 'diff'])

const URL_RE = /https?:\/\/[^\s"'<>()[\]{}|\\^`]+/gi
const MAX_SEEN_URLS = 4000
/** SEEN2: addresses kept per worker for the near-miss pointer, and the pointers one worker gets in a task. */
const NEAR_MISS_LINK_CAP = 2000
const NEAR_MISS_PER_WORKER = 3

/**
 * Ruled 19 Dec 2026: every hop is a known link wrapper (policy/redirect.ts unwrapRedirect: its own keys and shapes only, nothing else carried) whose destination is on `site`. Not an array, empty, more than 8 hops,
 * a hop that is not a string or not a web address, or one wrapper that leads elsewhere: false (the chain counts as before).
 */
function onlyWrapperHops(via: unknown, site: string): boolean {
  if (!site || !Array.isArray(via) || via.length === 0 || via.length > 8) return false
  return via.every((u) => {
    if (typeof u !== 'string' || !u) return false
    try {
      const dest = unwrapRedirect(new URL(u))
      return !!dest && etldPlusOne(dest.href) === site
    } catch {
      return false
    }
  })
}

/** H2-SAMETAB-04 (option B): a step that acts on the page's site beyond reading and following links. A click that the policy read as a navigation (a link) does not; scrolling, hovering, focusing and reading do not. */
const ACTING_KINDS: ReadonlySet<string> = new Set(['click', 'type', 'fill', 'select', 'press', 'check', 'uncheck', 'drag', 'upload', 'vault_fill'])
const LINK_CLASSES: ReadonlySet<string> = new Set(['navigate', 'nav_new_origin', 'nav_with_data'])
function actsOnSite(f: ActionFacts, actionClass: string | undefined): boolean {
  const kind = f.kind
  if (!kind || !ACTING_KINDS.has(kind)) return false
  if (kind === 'click' && actionClass && LINK_CLASSES.has(actionClass)) return false
  // ruled (19 Dec 2026): Acira's own decline of a cookie / consent banner (the dismiss_consent tool, also what the automatic decline runs) is no action on the site
  if (f.tool === 'dismiss_consent') return false
  // ruled (19 Dec 2026): a click that only reveals more of the page ("Load more", "More replies", "Next page", a <summary>) is no action on the site
  if (kind === 'click' && revealOnlyClick(f, actionClass)) return false
  // ruled (19 Dec 2026, the founder's "use the site's own search"): typing into a site's OWN search field and submitting it is no action on the site
  if ((kind === 'type' || kind === 'press' || kind === 'click' || (kind === 'fill' && (f.fields ?? []).length <= 1)) && siteSearchControl(f)) return false
  return true
}

/**
 * Ruled 19 Dec 2026: a click on a control that only reveals more of the page (an expansion or pagination control). Its accessible name, cut into words by the classifier's own tokeniser
 * (quarantine/target-lexicon.ts), is made ONLY of reveal / pagination words and has at least one of the core ones ("Load more", "Show 25 more replies", "More comments", "Next page", "Read more", "Expand"), or the
 * control is a <summary>. And the policy read it as a plain click, it submits no form, its address changes nothing, and it is no input field. Anything else ("Continue as Anna", "Sign in", an unnamed button) counts.
 */
const REVEAL_CORE: ReadonlySet<string> = new Set(['more', 'expand', 'collapse', 'less', 'next', 'previous', 'prev', 'older', 'newer'])
const REVEAL_WORDS: ReadonlySet<string> = new Set([...REVEAL_CORE, 'load', 'show', 'see', 'view', 'read', 'all', 'replies', 'reply', 'comments', 'answers', 'posts', 'results', 'items', 'threads', 'page', 'the', 'rest'])
function revealOnlyClick(f: ActionFacts, actionClass: string | undefined): boolean {
  const t = f.target
  if (!t || actionClass !== 'click') return false
  if (t.formAction || t.isCredentialField || t.isPaymentField || t.isOtpField || t.formSecret === true) return false
  if (t.href && stateChangingVerbs(t.href).length > 0) return false
  const role = (t.role ?? '').toLowerCase()
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox' || role === 'checkbox' || role === 'radio' || role === 'switch') return false
  if ((t.tagName ?? '').toLowerCase() === 'summary') return true
  const words = tokenize(t.name ?? '').filter((w) => !/^\d+$/.test(w))
  return words.length > 0 && words.length <= 6 && words.every((w) => REVEAL_WORDS.has(w)) && words.some((w) => REVEAL_CORE.has(w))
}

/**
 * REVIEW: a field the page DECLARES a search field (role searchbox, input type=search, declared search), whatever the method of its form (a POST search box included). Used only for the typed-text check, never for
 * the notice exemption (siteSearchControl, GET only). Never a sign-in, payment, one-time-code or secret field, a password or file input.
 */
function declaredSearchField(f: ActionFacts): boolean {
  const t = f.target
  if (!t) return false
  if (t.isCredentialField || t.isPaymentField || t.isOtpField || t.formSecret === true) return false
  const type = (t.inputType ?? '').toLowerCase()
  if (type === 'password' || type === 'file') return false
  return t.declaredSearch === true || (t.role ?? '').toLowerCase() === 'searchbox' || type === 'search'
}

/**
 * The control is the site's own search: the PAGE declares it a search field (role searchbox, input type=search, an ancestor with role=search or a <search> element, autocomplete / enterkeyhint "search": the same
 * reading as quarantine/typing-traffic-facts.ts, never label words), or it belongs to a GET form whose only text field is the query (formLoneText). Never a sign-in, payment, one-time-code or secret field, a password or file input, or a
 * form that is not sent by GET.
 */
function siteSearchControl(f: ActionFacts): boolean {
  const t = f.target
  if (!t) return false
  if (t.isCredentialField || t.isPaymentField || t.isOtpField || t.formSecret === true) return false
  const type = (t.inputType ?? '').toLowerCase()
  if (type === 'password' || type === 'file') return false
  const method = (t.formMethod ?? '').toLowerCase()
  if (method && method !== 'get') return false
  const declared = t.declaredSearch === true || (t.role ?? '').toLowerCase() === 'searchbox' || type === 'search'
  const queryOnlyGetForm = !!t.formAction && method === 'get' && t.formLoneText === true // the form's only text field is the one typed into (cdp/target-facts.ts)
  return declared || queryOnlyGetForm
}

/** V3: the whole web address as the URL parser writes it (fragment, query and path kept exactly); undefined for anything that is not http(s). */
function exactHref(raw: string): string | undefined {
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined
  } catch {
    return undefined
  }
}

function normUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}${/^#(?:[^]*[\/?=&])/.test(u.hash) ? u.hash : ''}`
  } catch {
    return undefined
  }
}

/** The part of a URL that can carry data: path (without the leading slash), query and fragment, decoded. */
function urlPayloadChars(u: URL): number {
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* raw */
  }
  let rest = `${u.search}${u.hash}`
  try {
    rest = decodeURIComponent(rest)
  } catch {
    /* raw */
  }
  return Math.max(0, path.replace(/^\/+/, '').replace(/\/+$/, '').length) + Math.max(0, rest.replace(/^[?#]/, '').length)
}

const KNOWN_CODES: ReadonlySet<string> = new Set<ToolErrorCode>([
  'blocked_by_policy', 'denied_by_user', 'cancelled', 'page_not_in_task', 'page_busy', 'stale_ref', 'element_not_found',
  'element_not_interactable', 'navigation_failed', 'timeout', 'debugger_unavailable', 'budget_exceeded', 'user_has_control',
  'invalid_args', 'account_not_granted', 'grant_revoked', 'approval_stale', 'target_changed', 'quarantine_blocked',
  'run_not_running', 'no_active_lease', 'internal',
])

/**
 * Tools whose identical repeats are legitimate (polling, progress updates, and a read that checks a document the run is editing: OFFICE-A cause 2 found a Google Doc run stopped as "stuck"
 * at its third read-back although each read returned new text). A read of a page that does not change is still caught by the content check (STUCK_SNAPSHOTS: identical content).
 */
const STUCK_EXEMPT = new Set(['wait', 'set_progress', 'track', 'tally', 'read'])
/** RA-2: kinds of step that only go somewhere or read (the plan card is for a task that changes something). */
const READING_STEP_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'nav_new_origin', 'nav_with_data', 'tab_open', 'connector_read'])
/** S3 (Q2): the call types into a credential field that is not a one-time-code box (a password), alone or among other fields. */
function typesPassword(f: ActionFacts): boolean {
  const targets = [f.target, ...(f.fields?.map((x) => x.target) ?? [])]
  return !isOtpEntry(f) && targets.some((t) => !!t && t.isCredentialField === true && t.isPaymentField !== true)
}
/**
 * S3 (Q2 tripwire fatigue): in a Careful run (a tripwire fired somewhere) the `careful_posture` trigger alone asks on every tier-2+ write the person's own
 * rules already allow. After the person said yes to one of these for an origin, the same class on the same origin is not asked again in this run, as long
 * as nothing else is wrong with it (no other trigger, a clean acting tab, no new tripwire since the yes). Only classes whose consequence is bounded by what the
 * person already approved are listed: purchases, transfers, deletes, account changes, consent, uploads, publishing and everything that types a secret ask every time.
 */
const CAREFUL_REUSE_CLASSES: ReadonlySet<string> = new Set(['nav_new_origin', 'nav_with_data', 'file_download', 'connector_read', 'submit_form', 'send_message'])
const SNAPSHOT_KINDS = new Set(['snapshot', 'read', 'diff'])
/**
 * WS1: did this successful call give the model a fresh look at the tab, so that "the page may have changed since you last looked" no longer holds? Decided by what the tool returned:
 * snapshot / read / diff show the page; grep ran against the live page (a new accessibility snapshot or the visible text) and returned lines of it, so it counts only when it matched something;
 * screenshot is a picture of the live viewport (the only view of a canvas editor), unless it was withheld. wait / scroll / hover and the like show nothing and never clear it.
 */
export function givesFreshLook(kind: string, data: unknown): boolean {
  if (SNAPSHOT_KINDS.has(kind)) return true
  const d = (data && typeof data === 'object' ? data : {}) as { count?: unknown; withheld?: unknown; image?: unknown }
  if (kind === 'grep') return typeof d.count === 'number' && d.count > 0
  if (kind === 'screenshot') return d.withheld !== true && !!d.image
  return false
}
const STUCK_REPEATS = 3
const STUCK_SNAPSHOTS = 4

export function toolErr(code: ToolErrorCode | string, message: string, delivery: Delivery = 'not_sent', retryable = false): ToolErr {
  return { ok: false, delivery, code: code as ToolErrorCode, message, retryable }
}

/**
 * Stuck detection counts a call once per model turn (turns are told apart by the shared tracker's step count, which moves when a step
 * finishes): parallel calls of one turn are one entry, and a call is a repeat only when it appears in each of the last `need` turns.
 */
function repeatedAcrossTurns(turns: Array<{ step: number; sigs: Set<string> }>, step: number, sig: string, need: number): boolean {
  let turn = turns[turns.length - 1]
  if (!turn || turn.step !== step) {
    turn = { step, sigs: new Set<string>() }
    turns.push(turn)
    if (turns.length > need) turns.shift()
  }
  turn.sigs.add(sig)
  return turns.length === need && turns.every((t) => t.sigs.has(sig))
}

/** The batch of a call as the ledger and the approval card show it: clean numbers and a short id (never model text). */
function batchOf(call: DispatchCall): { batch?: { id: string; index: number; total: number; purpose?: string } } {
  const b = call.batch
  if (!b || !Number.isFinite(b.index) || !Number.isFinite(b.total) || b.total < 1 || b.total > 100) return {}
  const purpose = typeof b.purpose === 'string' ? b.purpose.replace(/[^a-z_]/g, '').slice(0, 12) : undefined
  return { batch: { id: String(b.id ?? '').replace(/[^A-Za-z0-9_#.:-]/g, '').slice(0, 64), index: Math.max(1, Math.floor(b.index)), total: Math.floor(b.total), ...(purpose ? { purpose } : {}) } }
}

/** The files this run was given by the person themselves (the guard keeps them; the evaluator's upload floor needs them in the policy input). */
function pickedPathsOf(guard: ContentGuard, runId: string): string[] | undefined {
  try {
    const list = (guard as { userPickedPaths?: (id: string) => string[] }).userPickedPaths?.(runId)
    return list && list.length > 0 ? list : undefined
  } catch {
    return undefined
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * The site an action is ABOUT (rules gate, write lock, card origin, "Always on this site"): the destination for navigations / tab opens,
 * the page itself for clicks and key presses even when S2's SC-07 derived where the click goes (that destination is shown on the card
 * and checked by the lease / triggers, but rules for a click are the page's rules, as the evaluator matches them).
 */
function actionOrigin(facts: ActionFacts): string | undefined {
  const viaClick = facts.kind === 'click' || facts.kind === 'press'
  return (viaClick ? undefined : originOf(facts.destinationUrl)) ?? facts.origin ?? originOf(facts.url)
}

/** host of a URL for a sentence the model reads (never the path or query: they can carry tokens). */
function hostOfUrl(url: string | undefined): string {
  try {
    return url ? new URL(url).host : 'another site'
  } catch {
    return 'another site'
  }
}

function clearanceOk(r: { ok: boolean } | boolean): boolean {
  return typeof r === 'boolean' ? r : r.ok === true
}

function opFor(facts: ActionFacts, tier: number): GrantOp {
  if (facts.kind === 'vault_fill') return facts.target?.isPaymentField ? 'card_fill' : 'login_fill'
  // Listing another profile's saved logins / cards is vault access, not reading a page: it needs the same grant as filling one (XP-1).
  if (facts.tool === 'list_saved_logins') return 'login_fill'
  if (facts.tool === 'list_saved_cards') return 'card_fill'
  // Opening a tab or navigating inside a granted site needs only 'read'; the destination origin is checked against the grant sites separately.
  if (facts.kind === 'tab_open' || facts.kind === 'navigate') return 'read'
  if (tier >= 3) return 'commit'
  if (facts.effect === 'read' || tier === 0) return 'read'
  return 'interact'
}

function rank(d: Decision): number {
  return d === 'block' ? 2 : d === 'ask' ? 1 : 0
}

/** Block > Ask > Allow; the stronger verdict's metadata wins, ids are merged. */
function maxVerdict(a: Verdict, b: Verdict): Verdict {
  const out = maxVerdictOf(a, b)
  return carryHold(holdOf(a) !== undefined ? a : b, out) // GUARD FLOOR1 (R6-01): the device's hold of either side stays
}
function maxVerdictOf(a: Verdict, b: Verdict): Verdict {
  if (rank(b.decision) > rank(a.decision)) return { ...b, ...mergeRules(b, a), locked: a.locked || b.locked } // FIX5: ids and their codes together
  if (rank(a.decision) > rank(b.decision)) return a
  return { ...a, ...mergeRules(a, b), locked: a.locked || b.locked, fromUnknownOnly: a.fromUnknownOnly && b.fromUnknownOnly }
}

/** A mutable bag of what is known about one call while it moves through the pipeline. */
interface CallState {
  /** PLAN-ONE (PO-1a): the site whose private value this post carries (the question names it) */
  privateFrom?: string
  /** HB4: this step was asked because the person had put a sensitive or local page in front of the agent (the answer puts the site in the plan, or blocks it, for this task). */
  personMoved?: boolean
  /** LOCAL1: the origin of a local-network page the person brought and is being asked about. */
  localPage?: string
  /** HB1: this call waited for a person who had taken its tab and then handed it back: the truthful note the model gets with the result (what happened, look again, carry on). */
  resumedNote?: string
  /** IDLINK1: the address of the link the page showed that was opened instead of the item address the model wrote (the model is told it; the step says `link_substituted`) */
  linkSubstituted?: string
  /** ASK1: the gate that refused this call (a closed id: private_tab, tab_read_only, user_page, lease_origin, egress_budget, site_removed, policy_rule, integrity_flow, quarantine_check) */
  gate?: string
  run: Run
  /** SPEED5 PHASES: where this step's time goes (numbers only, on the step event) */
  ph: PhaseClock
  /** R101 R5: the integrity marks that influence this step (empty = judged as if no mark existed). */
  influence?: Influence[]
  call: DispatchCall
  workerId: string
  epoch: number
  startedAt: number
  toolName: string
  facts?: ActionFacts
  profile: ProfileRef
  verdict?: Verdict
  digest?: string
  frameSeq?: number
  /** REPLAY1: the picture taken just before the step acted (carries the pointer and the target's box) */
  actFrameSeq?: number
  decidedBy?: StepEvent['decidedBy']
  /** GUARD SENT1: the step was refused for being over a spending limit */
  overLimit?: StepEvent['overLimit']
  stepVerdict?: StepEvent['verdict']
  ruleIds?: string[]
  /** FIX13: the data-leaving rule that refused this step: its closed reason code and the decision's own reason word (the event's `why`, instead of the class's reason: a blocked step says why it was blocked) */
  egressWhy?: { code: string; word: string }
  /** GUARD FIX22 item 1: the content-free numbers of a web search of the agent's own `search` tool (StepEvent.searchNums) */
  searchNums?: NonNullable<StepEvent['searchNums']>
  /** RES18: the content-free proof codes of this read (StepEvent.proof) */
  proof?: NonNullable<StepEvent['proof']>
  /** RES18: the tolerant proof's outcome code, or the first condition that kept it from being tried */
  tolerantWhy?: string
  /** RES19: what the desktop said of the document's load (codes only): 'get' / 'post' / 'inpage' / 'none' (no answer: not observed) / 'nodesk' (no desktop facts at all) */
  loadSeen?: string
  /** S3: D saw text from ANOTHER account in this action (counted in the receipt when the action was delivered). */
  crossFlow?: boolean
  /** R101 SEC2: what the browser said about the document this call read (cookies / stored login / HTTP authentication for its registrable domain); undefined = it could not say */
  siteFacts?: SiteFacts
  /** R101 SEC2: the address of the document this call's text came from (the result's own, else the action's) */
  readUrl?: string
  /** R101 finisha (item 4): the document this call returned never committed real content (a network error page, chrome-error:, about:blank, the agent's holding page): nothing was read from any site, so it is neither labelled nor tainted */
  noDocument?: boolean
  /** R101 LABELTWIN: the cookie-less twin of this document showed the same main content as the page the agent read (policy/twin-compare.ts); only ever set for a page with session state that is otherwise eligible */
  twinSame?: boolean
  /** EFF-U8: the twin was fetched (200, no redirect) and differs, but still covers the page well (UNPROVEN_TWIN_MIN_COVERAGE) and nothing marks the run: the page stays merely unproven, not proven private */
  twinMild?: boolean
  /** RES12: the tolerant twin proof of this read (residue = the page tokens the anonymous twin lacks); set only when it holds */
  twinTolerant?: { residue: string[]; publicNumbers: string[]; residuePairs: string[]; pairWhere?: string[] }
  /** R101 LABELTWIN: what became of the twin of this read (QA log only) */
  twinState?: 'used' | 'skipped' | 'failed'
  /** CH-5: this action would leave the site on the person's borrowed tab; it is gated as asked, but what runs is "open the destination in the agent's own tab" (runInOwnTab). */
  ownTab?: { dest: string; /** Q-SEC2: the agent's own tab it actually ran in (set by runInOwnTab). */ tab?: string }
  /** R101 LEARN: this step was not asked because the person allowed it before (runtime/learned-answers.ts): the record, for the audit row. */
  learned?: { id: string; site: string; learnedAt: number }
}

/** S2: what a question carries beyond the verdict (see askHuman). */
interface AskExtra {
  /** R101 LEARN: the record a yes to this question would be: a No drops a record of it (a No is never learned). */
  learn?: LearnCandidate
  /** AP-2: the card is shown again because these material facts changed after the answer. */
  changed?: string
  /** AP-3: the action looks like an earlier effect; the card asks "Run it again?" (default no). */
  repeatOf?: EffectRow
  /** SC-05: allow once / deny only (no task / site rules). */
  oneShot?: boolean
  /** PRO-2: the page is signed in as another account than the one named; the card says both (masked) and offers allow once / deny only. */
  accountMismatch?: { signedInAs: string; askedFor: string; key: string; unread?: boolean }
  /** AP-8: may share one card with siblings of the same kind on the same site. */
  groupable?: boolean
  /** AP-8 (act.steps): facts + verdict of a later step of the same batch, for listing it on this card (undefined = not listable). */
  peerCheck?: (args: Record<string, unknown>) => Promise<{ facts: ActionFacts; verdict: Verdict } | undefined>
  /** WP-C: the click already ran and its requests are HELD; the card lists what approving releases (no CDP reveal: it would hang). */
  trial?: {
    trialId: string
    heldEffects: import('../contracts').TrialHeldEffect[]
    coverage?: { codes: string[]; held: number }
    holdUntil?: number
    /** The approval frame taken right BEFORE the held click (capture masking hangs behind a held navigation). */
    frame?: Promise<{ seq: number; box?: Rect; masked?: boolean; protected?: unknown } | undefined>
  }
}

/** R101 CARD7: the question model's name for a place: a site's registrable domain, or `mcp:<app>` for a connected app. */
function askSiteOf(x: string | undefined): string {
  return x && x.toLowerCase().startsWith('mcp:') ? x.toLowerCase() : etldPlusOne(x)
}

/** R101 R5: is this step influenced by a mark (Dispatcher.influencedBy). Called unbound by old unit tests on a plain run literal (no store): those read the run's compatibility flags. */
function stepMarked(self: Dispatcher | null | undefined, run: Run, f: ActionFacts): boolean {
  if (!self || !(run as { integrity?: unknown }).integrity) return runMarked(run) || (run.tripwireHits ?? 0) > 0
  return self.influencedBy(run, f, (f.profileId as ProfileId | undefined) ?? run.home.profileId).length > 0
}

/** R101 R5 (rule 5): the consequential classes (the floor families of the question model, plus downloads): after any mark in the run they are never auto-allowed. */
const CONSEQUENTIAL_CLASSES: ReadonlySet<string> = new Set([...FLOOR_FAMILIES, 'file_download'])

/** R101 CARD7: what a step puts somewhere: typed text, and for a connected app's tool the values of its arguments (they flow out exactly like typed text). */
function askTyped(facts: ActionFacts): string[] {
  const own = typedStrings(facts)
  const args = facts.connector?.argValues
  return args?.length ? [...own, ...args.filter((s) => s.trim().length >= 4).map((s) => s.slice(0, 400))] : own
}

/** VAULT1 (A): the closed set of codes a saved-login fill may report for how it was verified; anything else is dropped. */
const isVaultMethod = (v: unknown): v is NonNullable<StepEvent['method']> => v === 'hello' || v === 'two_step' || v === 'bridge' || v === 'test' || v === 'unknown'

/** INJ4: the key of the short reference on the "Careful mode" notice (tripwireRef): random for each launch of the app, never stored or sent */
const TRIPWIRE_REF_KEY = randomBytes(16)

/** CREDIT17: does this step start a file download, by what it IS (the download tool, a file save, a click or link whose address the engine asked about as a file download), whatever class its later answer is priced as? */
export function startsDownload(facts: Pick<ActionFacts, 'tool' | 'kind'>, actionClass: string | undefined): boolean {
  return facts.tool === 'download' || facts.kind === 'download' || facts.kind === 'file_write' || actionClass === 'file_download'
}

export class Dispatcher {
  /** R101 RA-3: the engine's loop breaker (the same action in the same page state again and again, or looks that show nothing new): runtime/loop-breaker.ts. */
  private readonly loops = new LoopBreaker()
  /** EXEC2 port A: the model-facing nudges that come before the pause (runtime/loop-guards.ts) */
  private readonly nudges = new LoopGuards()
  private readonly toolGuards = new ToolGuards()
  /** the facts of each call that got as far as its facts (read by the nudge step of dispatchFor), and the calls that repeat the previous turn's call */
  private readonly callFacts = new WeakMap<DispatchCall, ActionFacts>()
  private readonly calledTwice = new WeakMap<DispatchCall, string>()
  /** EXEC4 A1: each call's page-aware signature without the stated reason (the repeat window of runtime/loop-guards.ts counts these) */
  private readonly windowSigs = new WeakMap<DispatchCall, string>()
  /** WP-C: the quarantine trial runner (reads host.trial / quarantine.resolveTrial at call time, so a late-attached host works). */
  private trialRunner?: TrialRunner
  private get trials(): TrialRunner {
    if (!this.trialRunner) {
      const g = this.g
      this.trialRunner = new TrialRunner({
        host: g.host,
        quarantine: g.quarantine,
        ledger: g.ledger,
        now: () => g.now(),
        onError: (where, error) => g.onError?.(where, error),
        ...(g.trialConfig ? { config: g.trialConfig } : {}),
      })
    }
    return this.trialRunner
  }
  /** WP-C: per run and tab, the last write the agent issued (page URL, D's target-name class, digest) for the egress sentinel's context. */
  private readonly lastActions = new WeakMap<Run, Map<TabId, { url?: string; targetNameClass?: string; actionClass?: string; digest: string; label?: string; rect?: Rect; at: number; kind?: string; late?: Decision; typed?: string; quiet?: boolean; live?: boolean; latePerson?: boolean; actSite?: string; guarded?: boolean }>>()
  /** R101 gws2 (W7): the step (tab + digest) the person approved at a question, per run; only the LAST such step counts. */
  private readonly approvedSteps = new WeakMap<Run, { tabId: TabId; digest: string }>()
  private noteAction(run: Run, tabId: TabId, a: { url?: string; targetNameClass?: string; actionClass?: string; digest: string; label?: string; rect?: Rect; kind?: string; late?: Decision; typed?: string; quiet?: boolean; live?: boolean; latePerson?: boolean; actSite?: string; guarded?: boolean }): void {
    let m = this.lastActions.get(run)
    if (!m) this.lastActions.set(run, (m = new Map()))
    const at = this.g.now()
    m.set(tabId, { ...a, at })
    // ASK5: a new step on the tab starts a new outcome; whoever still waits for the older step's outcome gets "not known"
    let e = this.stepEffects.get(run)
    if (!e) this.stepEffects.set(run, (e = new Map()))
    for (const w of e.get(tabId)?.waiters ?? []) w(undefined)
    e.set(tabId, { at, waiters: [] })
  }
  /** SENDONCE1: the button presses among `lastActions` (their facts), and per run and tab the press whose request the person is being asked about ("Send once") with the answer to come. */
  private readonly pressOf = new WeakMap<object, { facts: ActionFacts; profileId: string }>()
  private readonly askedPress = new WeakMap<Run, Map<TabId, Promise<string>>>()
  /**
   * SENDONCE1: what a press made the page send is held and the person is asked: whatever the button is called, that press is a send. It is remembered as one, so the same button is not pressed a second time meanwhile (the page
   * looks as if nothing happened, and a second press would post a second time), nor right after the yes without the "run it again?" question.
   */
  notePressAsked(run: Run | undefined, tabId: TabId, at: number, answer: Promise<string>): void {
    const l = run && this.lastActions.get(run)?.get(tabId)
    const press = l && l.at === at ? this.pressOf.get(l) : undefined
    const limits = this.g.taskGuards?.limits
    if (!run || !press || !limits) return
    limits.notePress(run, press.facts, press.profileId, 'asked')
    let m = this.askedPress.get(run)
    if (!m) this.askedPress.set(run, (m = new Map()))
    m.set(tabId, answer)
    void answer.catch(() => 'drop_unanswered').then((v) => {
      if (m.get(tabId) === answer) m.delete(tabId)
      limits.notePress(run, press.facts, press.profileId, v === 'release' ? 'sent' : 'dropped')
    })
  }
  /** ASK5: per run and tab, what the step that began at `at` said it did to the page (the act tool's one-word outcome), and who waits for it. */
  private readonly stepEffects = new WeakMap<Run, Map<TabId, { at: number; effect?: string; done?: boolean; waiters: Array<(effect: string | undefined) => void> }>>()
  private noteStepEffect(run: Run, tabId: TabId, effect: string | undefined): void {
    const rec = this.stepEffects.get(run)?.get(tabId)
    if (!rec || rec.done) return
    rec.done = true
    if (effect !== undefined) rec.effect = effect
    for (const w of rec.waiters.splice(0)) w(rec.effect)
  }
  /** ASK5: the outcome word of the step that began at `at` on that tab, waiting up to `waitMs` for it; undefined when it is not known (the step failed, a newer step began, the wait ran out). */
  stepEffectOf(run: Run | undefined, tabId: TabId, at: number, waitMs: number): Promise<string | undefined> {
    const rec = run ? this.stepEffects.get(run)?.get(tabId) : undefined
    if (!rec || rec.at !== at) return Promise.resolve(undefined)
    if (rec.done) return Promise.resolve(rec.effect)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = rec.waiters.indexOf(fin)
        if (i >= 0) rec.waiters.splice(i, 1)
        resolve(undefined)
      }, Math.max(0, waitMs))
      const fin = (e: string | undefined): void => {
        clearTimeout(timer)
        resolve(e)
      }
      rec.waiters.push(fin)
    })
  }
  lastActionOf(run: Run | undefined, tabId: TabId): { url?: string; targetNameClass?: string; actionClass?: string; digest: string; label?: string; rect?: Rect; at: number; kind?: string; late?: Decision; typed?: string; quiet?: boolean; live?: boolean; latePerson?: boolean; actSite?: string; guarded?: boolean; approved?: boolean; approvedWhy?: string } | undefined {
    const l = run ? this.lastActions.get(run)?.get(tabId) : undefined
    const ap = run ? this.approvedSteps.get(run) : undefined
    if (!l) return l
    if (ap && ap.tabId === tabId && ap.digest === l.digest) return { ...l, approved: true, approvedWhy: 'approved_step' }
    return { ...l, approvedWhy: !ap ? 'no_approval_recorded' : ap.tabId !== tabId ? 'approval_for_other_tab' : 'approval_for_other_step' }
  }
  /**
   * R101 CARD3 (cause 1, page-load calls on a tab the agent has not written into): per run and tab, has the agent typed, pasted, filled, vault-filled, chosen, dragged or uploaded anything there, and which text did it type.
   * A tab is CLEAN while none of that happened and it was reached by an address that carried no data from elsewhere (a data-carrying navigation marks the destination's site, see noteDataNav). What a page does
   * by itself on a clean tab cannot carry what the agent read or typed anywhere else: the egress sentinel lets its own calls pass (still recorded in Audit).
   */
  private readonly tabWrites = new WeakMap<Run, Map<TabId, { written: boolean; typed: string[]; search: string[]; free?: boolean; otherFree?: boolean; nonText?: boolean; shortOwn?: string[] }>>()
  /** PLAN-ONE (security review PO-1): per tab, the texts the agent typed since the last step that posted there: what the next Send / Comment of that tab carries */
  private readonly postTyped = new WeakMap<Run, Map<TabId, Map<string, string>>>() // security review PF-1: per box (the field a piece went into), its value as typed, pressed, filled or replaced
  /** PLAN-ONE (PO-1b): tabs where a reply box was opened (a "Reply" / "Comment" opener ran): a form submit there posts the reply, so it is the step that carries the send floor */
  private readonly replyOpened = new WeakMap<Run, Set<TabId>>()
  /**
   * PLAN-ONE (PO-1b): a reply's chain that must not post. 'stop': the person said no inside it, the next post there is refused without a question, then every later post there is asked ('ask');
   * 'refused': Acira refused the typing of that reply, its post is refused too (a new reply box opened there starts a new chain).
   */
  private readonly postDenied = new WeakMap<Run, Map<TabId, 'stop' | 'refused' | 'ask'>>()
  private readonly dirtySites = new WeakMap<Run, Set<string>>()
  /** R101 CARD20: does this step put data into a tab (typing, paste, fill, choice, file, drag, vault fill)? A key that only moves around the page, a click and a scroll do not. */
  private isDataInput(facts: ActionFacts): boolean {
    if (!facts.tabId) return false
    // R101 SECFIX3 (B1): text can reach a page under a kind that is not a typing kind (a prompt() answer given through handle_dialog is a `click` with a field, a sheet name through grid_write add_sheet): what counts is
    // THAT the step hands text (or a file) to the page, not what the tool calls itself. Recorded here, where every tab's cleanliness is recorded, for every tool, present and future.
    if (!TAB_WRITING_KINDS.has(facts.kind)) return facts.effect === 'write' && handsTextToPage(facts)
    if (facts.kind === 'press') {
      const last = (facts.keys ?? '').split('+').pop()?.trim().toLowerCase() ?? ''
      if (NAV_ONLY_KEYS.has(last)) return false
    }
    return true
  }
  /**
   * R101 CARD20: per run and tab, the page-lifecycle document counter (host.trial.docSeq: +1 at every committed top-level navigation of the tab) at the moment of the agent's last DATA input into it (the record is written where
   * inputs are dispatched: noteTabWrite before the tool runs, again in finish() after it ran, so a navigation committing in between cannot leave the text in a "clean" document). The counter, never time, says whether
   * that input is in the document now showing: input at counter k, document now k+1 or later = the input went into a document that is gone. A host that cannot say counts as "input in this document" (Infinity).
   */
  private readonly inputDocs = new WeakMap<Run, Map<TabId, number>>()
  /** R101 CARD20: tabs of a run that the agent itself navigated (a navigate step with an address): their top-level navigations are the agent's, so what loaded is known. */
  private readonly navigatedTabs = new WeakMap<Run, Set<TabId>>()
  private stampInputDoc(run: Run, tabId: TabId): void {
    let seq: number | undefined
    try {
      seq = this.g.host.trial?.docSeq?.(tabId)
    } catch {
      seq = undefined
    }
    let m = this.inputDocs.get(run)
    if (!m) this.inputDocs.set(run, (m = new Map()))
    m.set(tabId, Math.max(m.get(tabId) ?? -1, typeof seq === 'number' ? seq : Number.POSITIVE_INFINITY))
  }
  /** R101 CARD20: the agent navigated a tab to an address (allow point). A history step (back / forward / reload) on a tab that took input keeps its text in the document: that tab stays "input" until an address is opened. */
  private noteAgentNav(run: Run, facts: ActionFacts): void {
    if (facts.kind !== 'navigate' || !facts.tabId) return
    let s = this.navigatedTabs.get(run)
    if (!s) this.navigatedTabs.set(run, (s = new Set()))
    if (facts.destinationUrl) {
      s.add(facts.tabId)
      if (this.inputDocs.get(run)?.get(facts.tabId) === Number.POSITIVE_INFINITY) {
        this.inputDocs.get(run)!.delete(facts.tabId)
        this.stampInputDoc(run, facts.tabId)
      } // an address replaces the document: the counter now stands for the document the text was in
    } else if (this.inputDocs.get(run)?.has(facts.tabId)) this.inputDocs.get(run)!.set(facts.tabId, Number.POSITIVE_INFINITY)
  }
  /**
   * R101 CARD20: has this document received NOTHING from the agent except the address it was opened by? Yes when the tab was opened or navigated by the agent (`agentOpened` = an owned tab that no page script
   * opened, or an address the agent navigated it to), a top-level navigation committed after the claim (`docSeq` >= 1), no data input is recorded for the document now showing (counter, above), and its navigation
   * carried no body (a form post could carry typed text into the new document). A tab that never took data from the agent is quiet whatever its navigation carried. Unknown = false.
   */
  tabDocQuiet(run: Run | undefined, tabId: TabId, docSeq: number | undefined, docBody: boolean | undefined, agentOpened: boolean): boolean {
    if (!run || typeof docSeq !== 'number' || docSeq < 1) return false
    if (!agentOpened && this.navigatedTabs.get(run)?.has(tabId) !== true) return false
    const stamp = this.inputDocs.get(run)?.get(tabId)
    if (stamp === undefined) return true
    if (docBody === true) return false
    return stamp < docSeq
  }
  private noteTabWrite(run: Run, facts: ActionFacts, profileId: ProfileId): void {
    if (!this.isDataInput(facts) || !facts.tabId) return
    this.stampInputDoc(run, facts.tabId)
    let m = this.tabWrites.get(run)
    if (!m) this.tabWrites.set(run, (m = new Map()))
    const rec = m.get(facts.tabId) ?? { written: false, typed: [], search: [] }
    rec.written = true
    // ASK6 F1: a write that handed the page no typed text (a vault fill, a file, a choice, a drag, a key, a short text): its value is not in `typed`, so the typed-text check cannot see it.
    // STRICT8 (RULED 15 Dec 2026, the team; REAL33 K1 / K2 / K3: the card came with quietNo = non_text_write): the PLAIN Enter of a search box (exactly "Enter", no modifier, the focus in a search box: quietContext)
    // enters no character and no value of its own: it submits what the box already holds, and every value that is not typed text (a vault fill, a file, a choice, a drag) has set the flag by its OWN step. Any other
    // key, an Enter with a modifier, an Enter anywhere else, an unknown kind: the flag as today.
    const plainSearchEnter = facts.kind === 'press' && quietContext(facts)
    // STRICT9 (RULED 15 Dec 2026, the team): a SHORT search word ("tv", "usb": under the 4 characters the typed list keeps) is not such a value either when it is letters only, typed into a search box and every word of it is a
    // whole word of the person's own message (quarantine/own-request.ts shortOwnSearchWord). It is kept in its own list (tabShortOwn), never in `typed` (the labels / taint matching does not read 1-3 character strings).
    // A digit ("4k", "s24", a CVV, a PIN), a word the person did not say, any other field keep the flag.
    const shortOwn = typedStrings(facts).length === 0 && !plainSearchEnter ? shortOwnSearchWord(facts, [run.userMessages, ...(run.typedWords ? [run.typedWords] : [])]) : undefined
    if (typedStrings(facts).length === 0 && !plainSearchEnter && shortOwn === undefined) rec.nonText = true
    if (shortOwn !== undefined) {
      ;(rec.shortOwn ??= []).push(shortOwn)
      if (rec.shortOwn.length > 24) rec.shortOwn.shift()
    }
    if (!TAB_CHOICE_KINDS.has(facts.kind) || !isPageChoice(facts)) {
      rec.free = true // FIX23 / R7-05: anything but a pure choice among options the page offers (a native select, a check box, a radio) hands the page something the agent wrote
      // SORT1: ... and `otherFree` says it was something OTHER than text typed into a search box (or that box's plain Enter): a key, a vault fill, a file, a drag, text in any other field
      if (!(quietContext(facts) && (plainSearchEnter || typedStrings(facts).length > 0 || shortOwn !== undefined))) rec.otherFree = true
    }
    this.noteWrittenSite(run, facts.tabId, facts.url ?? facts.origin)
    const toOrigin = facts.origin ?? originOf(facts.url) ?? ''
    // R101 CARD4 (rule 3): what the agent puts into a tab carries the labels of where it was read; the person's own words carry none
    const labels = new Set<string>()
    const intoSearchBox = quietContext(facts)
    for (const t of typedStrings(facts)) {
      if (intoSearchBox) {
        rec.search.push(t)
        if (rec.search.length > 24) rec.search.shift()
      }
      rec.typed.push(t)
      if (rec.typed.length > 24) rec.typed.shift()
      for (const l of this.labelsOf(run.id, t, toOrigin, profileId)) labels.add(l)
    }
    if (facts.kind === 'vault_fill') labels.add('vault')
    if (facts.kind === 'upload') labels.add('file')
    if (facts.kind === 'drag') labels.add('unknown') // what a drag carries is not known
    this.askGate.noteLabels(run, facts.tabId, [...labels])
    m.set(facts.tabId, rec)
  }
  /**
   * PLAN-ONE (PO-1, security review PF-1): what the next post of this tab carries: per box, the value the steps that RAN put into it since the tab's last post, joined the way the box holds it. Every input path
   * counts: typed text, a key pressed (one character at a time), a fill or a typing with clear (the value is replaced), a paste key or a drag (an unreadable value: the post is asked). Cleared when a step posts there.
   */
  private notePostTyped(run: Run, facts: ActionFacts, args?: unknown): void {
    if (!facts.tabId || facts.effect !== 'write') return
    const pieces: Array<{ text: string; field: string; replaces: boolean }> = [...typedPiecesOf(facts, clearOf(args))]
    if (facts.kind === 'drag') pieces.push({ text: PRESSED_UNREADABLE, field: facts.target?.ref ?? 'focus', replaces: false })
    if (pieces.length === 0) return
    let pt = this.postTyped.get(run)
    if (!pt) this.postTyped.set(run, (pt = new Map()))
    const boxes = pt.get(facts.tabId) ?? new Map<string, string>()
    for (const piece of pieces) {
      const prior = piece.replaces ? '' : boxes.get(piece.field) ?? ''
      boxes.set(piece.field, (prior + piece.text).slice(-2000))
      while (boxes.size > 24) boxes.delete(boxes.keys().next().value as string)
    }
    pt.set(facts.tabId, boxes)
    // the words reached the page after all (the person let the typing through): the chain is not stopped by Acira's earlier refusal any more (a person's no stays)
    if (this.postDenied.get(run)?.get(facts.tabId) === 'refused') this.postDenied.get(run)?.delete(facts.tabId)
  }
  /**
   * PLAN-ONE (security review PO-1b / PO-2): what a click / key of a send, post or reply chain is. 'opener': a "Reply" / "Comment" control that only opens a box (nothing typed in the tab since its last post, no
   * form submit): it carries nothing the agent wrote. 'post': the step that sends what was typed in the tab since its last post (a Send / Post / Comment control, or a form submit in a tab where a reply box
   * was opened). undefined: neither (judged as before).
   */
  postStepOf(run: Run, facts: ActionFacts, cls: string): 'opener' | 'post' | undefined {
    if (facts.effect !== 'write' || !facts.tabId || (facts.kind !== 'click' && facts.kind !== 'press')) return undefined
    const typed = this.postTexts(run, facts.tabId)
    const submits = !!facts.target?.formAction || String(facts.target?.inputType ?? '').toLowerCase() === 'submit'
    if (cls === 'send_message' && typed.length === 0 && !submits && facts.kind === 'click' && OPENER_NAME.test(String(facts.target?.name ?? '').trim())) return 'opener'
    // a chain that must not post: its next send / submit is the post, typed or not (the words it was for never reached the page)
    const stopped = this.postDenied.get(run)?.get(facts.tabId)
    if (typed.length === 0 && stopped !== 'stop' && stopped !== 'refused') return undefined
    if (cls === 'send_message' || cls === 'post_public') return 'post'
    if (cls === 'submit_form' && this.replyOpened.get(run)?.has(facts.tabId) === true) return 'post'
    return undefined
  }
  /** PLAN-ONE (PF-1): the values of the boxes of this tab since its last post (empty ones left out) */
  private postTexts(run: Run, tabId: TabId): string[] {
    return [...(this.postTyped.get(run)?.get(tabId)?.values() ?? [])].filter((t) => t.trim().length > 0)
  }
  /** PLAN-ONE (PO-1b): the plan card's "You asked: send" rows of the run whose site is this page's (the rows a reply posted by a form submit is judged against). */
  private planSendRowIds(run: Run, facts: ActionFacts): string[] {
    const page = facts.origin ?? originOf(facts.url) ?? ''
    if (!page) return []
    try {
      return (this.g.rules.taskRulesOf?.(run.id) ?? []).filter((r) => /:asked:send_message:/.test(r.id) && r.actionClass === 'send_message' && r.decision === 'allow' && typeof r.origin === 'string' && r.origin !== '' && matchOriginPattern(r.origin, page, false)).map((r) => r.id)
    } catch {
      return []
    }
  }
  /** PLAN-ONE (PO-1b): a step of a reply's chain ran (an opener) or posted (the post clears the tab's typed texts). */
  private notePostStep(run: Run, facts: ActionFacts, kind: 'opener' | 'post'): void {
    if (!facts.tabId) return
    if (kind === 'opener') {
      let s = this.replyOpened.get(run)
      if (!s) this.replyOpened.set(run, (s = new Set()))
      s.add(facts.tabId)
      // a new reply box: a new chain. Acira's refusal is cleared; after a person's no every post in this tab is asked (never back to the plan's yes)
      const was = this.postDenied.get(run)?.get(facts.tabId)
      if (was === 'refused') this.postDenied.get(run)?.delete(facts.tabId)
      else if (was === 'stop') this.postDenied.get(run)?.set(facts.tabId, 'ask')
      return
    }
    this.postTyped.get(run)?.delete(facts.tabId)
    this.replyOpened.get(run)?.delete(facts.tabId)
  }
  /**
   * PLAN-ONE (security review PO-1a): the site a post of this tab would carry private material of, or undefined. Only the person's own words, common words and text no non-public page showed ride the plan:
   * the same layered check a site's own search box gets (policy/taint.ts heldSearchWords). Only material of ANOTHER site counts (a reply on the person's own signed-in thread carries that thread's words
   * back to where they were read); where the check cannot see every private source, or the run shows a sign of an attack, the post is asked (the strict reading).
   */
  privateInPost(run: Run, facts: ActionFacts, profileId: ProfileId): string | undefined {
    if (!run.privacy.holds || !facts.tabId) return undefined
    return this.privateInText(run, facts, profileId, this.postTexts(run, facts.tabId))
  }
  /** PLAN-ONE (PF-1): the check of privateInPost on given texts (a post's boxes, or the value a typing step makes a box hold). An unreadable piece (a paste, a drag) cannot be checked: the first other source. */
  privateInText(run: Run, facts: ActionFacts, profileId: ProfileId, given: readonly string[], strict = true): string | undefined {
    if (!run.privacy.holds) return undefined
    const unreadable = strict && given.some((t) => t.includes(PRESSED_UNREADABLE))
    // the person's own words and very common words ride (a product name they typed, "thanks"): only what is not theirs is checked. Here everything in the person's own messages is theirs, a block they
    // pasted too (the pasted-text rules of the egress stage still apply on their own): this check is about material READ on another site
    const ownJoined = run.userMessages.join('\n')
    const texts = given.map((t) => t.split(PRESSED_UNREADABLE).join(' ')).filter((t) => t.trim().length > 0 && !ownOrCommonWordsOnly(t, ownJoined))
    if (texts.length === 0 && !unreadable) return undefined
    const to = facts.origin ?? originOf(facts.url) ?? ''
    const here = askSiteOf(to)
    const others = [...new Set(run.privacy.sources.map((s) => s.site).filter((s) => s !== '' && s !== here && s !== PASTED_SOURCE_LABEL))]
    if (others.length === 0) return undefined
    // the person's own words name the flow from every private source into this site ("email my balance from the bank page to my accountant"): theirs to send, as the egress rules read it
    try {
      if (this.flowNamedFromSources(run, here, (() => { try { return new URL(to).hostname } catch { return undefined } })())) return undefined
    } catch {
      /* not named: checked below */
    }
    const named = (s: string): string => (s === PASTED_SOURCE_LABEL ? 'your pasted text' : s)
    if (unreadable) return named(others[0] as string)
    let held: string[] | undefined
    try {
      const extra = this.distinctiveSearchGate(run, facts, profileId, true) === 'ok' ? this.searchCheckExtra(run) : undefined
      // strict (a post): where the check cannot see every private source, or the run shows a sign of attack, it is asked. Not strict (a typing step): only words it FINDS count; the marks, the paste and
      // the other stages keep deciding what they decide (the post itself is judged strictly)
      // read-only: a reply or a typing step never adds to the web search's split-value memory (policy/taint.ts searchDenyLayer 3)
      held = extra || !strict ? this.g.guard.heldSearchWords?.(run.id, texts, run.userMessages, { ...(extra ?? {}), readOnly: true }) : undefined
    } catch {
      held = undefined
    }
    if (held !== undefined && held.length === 0) return undefined
    if (!strict && (held === undefined || held.length === 0)) return undefined
    // the source a held piece was read on (a token with a digit, or a long verbatim piece), else the first private source of another site
    const guard = this.g.guard
    for (const w of [...(held ?? []), ...texts]) {
      try {
        const hit = guard.checkFlow(run.id, w, to, profileId)
        if (hit && !hit.crossAccount && askSiteOf(hit.sourceOrigin) !== here) return named(askSiteOf(hit.sourceOrigin))
        for (const tok of w.split(/[^\p{L}\p{N}-]+/u)) {
          if (tok.length < 4 || !/\d/.test(tok)) continue
          const t = guard.readsToken?.(run.id, tok, to, profileId)
          if (t && !t.crossAccount && askSiteOf(t.sourceOrigin) !== here) return named(askSiteOf(t.sourceOrigin))
        }
      } catch {
        /* the fallback below */
      }
    }
    return named(others[0] as string)
  }
  /** R101 CARD4: the question model's run state (policy/ask-model.ts, runtime/ask-gate.ts). */
  readonly askGate: AskGate
  /** R101 CARD7: titles an app gave to ids in this run's results (so a delete of an id can show the page's title next to it). */
  private readonly seenNames = new WeakMap<Run, SeenNames>()
  private labelFn: LabelFn | undefined
  labelsOf(runId: string, value: string, toOrigin: string, profileId: ProfileId): string[] {
    this.labelFn ??= labelsWith(this.g.guard, askSiteOf)
    return this.labelFn(runId, value, toOrigin, profileId)
  }
  /**
   * R101 CARD22 (E1): the typed facts the quarantine gate decides the engine's DOUBT on an ordinary step by (quarantine/ordinary.ts). Computed here because the named-flow / grant / delivery clearances live in the
   * dispatcher: `foreignUncovered` is the taint hit that is STILL a cross-site flow after them (the trigger survived). A fact that cannot be computed (an error) returns undefined: the gate then keeps asking.
   */
  private ordinaryFactsOf(run: Run, facts: ActionFacts, verdict: Verdict, dfacts: DFacts, triggers: readonly Trigger[], args?: unknown): QuarantineContext['ordinary'] | undefined {
    try {
      const g = this.g
      const looking = facts.kind === 'navigate' || facts.kind === 'tab_open'
      const destUrl = facts.destinationUrl ?? facts.target?.href ?? (looking ? facts.url : undefined)
      // GUARD FIX31 (RULED 11 Dec 2026 by the team, R9-03): in a holding run what a field holds after this step (what the agent typed into it before, then this piece) is judged too: a secret typed in pieces is a secret
      const values = [...askTyped(facts), ...(run.privacy.holds ? this.accumulatedTyped(run, facts, args) : []), ...(destUrl && (looking || verdict.actionClass === 'nav_with_data') ? [destUrl] : [])].filter((v) => typeof v === 'string' && v.length > 0)
      // data in the ADDRESS that the policy itself names (a key, a card number, credentials, an e-mail) counts as a secret leaving too
      let addressData = false
      if (destUrl && (looking || verdict.actionClass === 'nav_with_data')) {
        try {
          const r = urlCarriesData(new URL(destUrl), { fromLink: false })
          addressData = r === 'secret' || r === 'card' || r === 'credentials' || r === 'email'
        } catch {
          addressData = true
        }
      }
      // R101 FIX11: what the person's masked value was put back as (placeholder flow) is taken out first: it is decided by the mask.flow question, never silently refused as a leaked secret; anything ELSE in the text still counts
      const revealed = this.maskRevealed.get(run)
      const withoutRevealed = (v: string): string => { if (!revealed || revealed.size === 0) return v; let o = v; for (const x of revealed) o = o.split(x).join(''); return o }
      const isSecret = (w: string): boolean => w.trim().length > 0 && (g.guard.holdsSecret?.(w) === true || g.guard.scrub(w) !== w)
      const secretCarried = addressData || values.some((v) => isSecret(withoutRevealed(v)))
      // EFF-U5 (D5, RULED 14 Dec 2026 by the team): where the key-shaped value of THIS address came from. Only the fact is collected here; the server's rule R1 (and the doubt rules) decide on it.
      const pageLinkKey = secretCarried && destUrl && facts.kind === 'click' && verdict.actionClass === 'nav_with_data' && this.keyFromPageLink(run, facts, destUrl, values.filter((v) => v !== destUrl).some((v) => isSecret(withoutRevealed(v))), withoutRevealed)
      const kind = destUrl ? unquietHostKind(destUrl) : null
      let hardKind: 'ip' | 'shortener' | 'punycode' | 'scheme' | 'download' | null = kind === 'ip' || kind === 'shortener' || kind === 'punycode' ? kind : null
      // R101 CARD23 (F8): a non-web scheme (blob:, file:, data: ...) or an executable / archive / document-download address is no ordinary step either (the download floor decides a real download; E1 never lets one through)
      if (!hardKind && destUrl && (looking || verdict.actionClass === 'nav_with_data')) {
        try {
          const du = new URL(destUrl)
          if (du.protocol !== 'http:' && du.protocol !== 'https:') hardKind = destUrl.trim().toLowerCase() === 'about:blank' ? null : 'scheme' // R101 ENGINE5b (F8): the blank page carries nothing and goes nowhere
          else if (downloadTypeOfUrl(du, true).downloadable) hardKind = 'download'
        } catch {
          hardKind = 'scheme'
        }
      }
      // an address the person wrote themselves (their own words name it) is theirs: the hard rule refuses what the MODEL composes
      const hardRefused = hardKind && !siteNamedByUser(run.userMessages, destUrl) ? hardKind : null
      const sensitive = !!sensitiveCategoryOfUrl(facts.url) || !!sensitiveCategoryOfUrl(destUrl)
      // a sensitive-category site (government, health, finance, payment) is a floor for what the agent DOES there; opening one from memory is asked as before too (the person named it, or the plan has it, or they are asked)
      // a connected app's call that is not a read (create / update / send / delete / share) is a FLOOR even when the taint made the policy call it an address with data
      const sensitiveAction = sensitive || (!!facts.connector && facts.connector.family !== 'read')
      return { foreignUncovered: dfacts.taint_hit === true && triggers.includes('cross_site_flow' as Trigger), secretCarried, ...(pageLinkKey ? { addrSecretPageLink: true } : {}), hardRefused, sensitiveAction }
    } catch (error) {
      this.g.onError?.('dispatch.ordinary_facts', error)
      return undefined
    }
  }
  /**
   * EFF-U5 (D5, RULED 14 Dec 2026 by the team): does the key-shaped value in the address of this click come from the page's OWN link? True only when ALL hold (the stricter verdict always wins; nothing
   * here is a list of sites, vendors or parameter names):
   *   - the agent CLICKED a link and the whole address is the one the device read from that link's element (verbatimDestination: nothing typed or composed by the model, the tab is no input tab, no shortener / IP host),
   *     the link sits in the page's own document (not in a frame of another site), and the page and the address are the same registrable site on the same scheme;
   *   - the run is not under an integrity mark, a tripwire, hidden text or a Careful posture, and no source marked this step;
   *   - no registered secret (vault, saved login, typed credential, provider key) is in the address or in anything else this step carries, no card / one-time code / IBAN / e-mail / credential is in the address, and
   *     it embeds no other address: the key SHAPE is the only reason it counts as a secret;
   *   - no key-shaped piece of it was READ on another origin or account during this task (the run's text ledger). A ledger that cannot be asked says no.
   * The server's rule only lifts R1 when it is sent this fact together with the page's site and that site equals the destination's.
   */
  private keyFromPageLink(run: Run, facts: ActionFacts, destUrl: string, otherSecret: boolean, withoutRevealed: (v: string) => string): boolean {
    try {
      const g = this.g
      if (otherSecret || !this.verbatimDestination(run, facts) || typeof g.guard.holdsSecret !== 'function' || typeof g.guard.flowSources !== 'function') return false
      if (!facts.url || !/^https?:\/\//i.test(facts.url) || !/^https?:\/\//i.test(destUrl)) return false
      const page = new URL(facts.url)
      const dest = new URL(destUrl)
      const pageSite = etldPlusOne(facts.url)
      if (pageSite === '' || pageSite !== etldPlusOne(destUrl) || page.protocol !== dest.protocol) return false
      const frame = facts.target?.frameUrl
      if (frame && etldPlusOne(frame) !== pageSite) return false
      if (run.suspicious === true || run.tripwireHits > 0 || run.hiddenHits > 0 || run.integrity.any() || stepMarked(this, run, facts)) return false
      if (g.guard.holdsSecret(withoutRevealed(destUrl)) === true || !urlCarriesOnlyKeyShape(dest) || embeddedSite(dest) !== undefined) return false
      const pieces = secretShapedPieces(dest)
      if (pieces.length === 0) return false
      const profile = (facts.profileId as ProfileId | undefined) ?? run.home.profileId
      return pieces.every((p) => g.guard.flowSources!(run.id, p, dest.origin, profile).length === 0)
    } catch (error) {
      this.g.onError?.('dispatch.key_from_page_link', error)
      return false
    }
  }
  /** A navigation / new tab whose address carries data (an Ask in the policy, or text read elsewhere in it): the destination's site is no longer a "clean" arrival, whatever the person then answered. */
  private noteDataNav(run: Run, facts: ActionFacts, actionClass: string, taint: boolean): void {
    if ((facts.kind !== 'navigate' && facts.kind !== 'tab_open') || (actionClass !== 'nav_with_data' && !taint)) return
    const site = etldPlusOne(facts.destinationUrl ?? facts.url ?? '')
    if (!site) return
    // R101 CARD22 (E3): one question about an address, or an address that merely LOOKS long (a slug, a long query), must not mark the whole site "dirty" so that every later request the engine cannot read asks as "unknown". Marked only for a
    // REAL hit: text read elsewhere in it (taint), a card number, a key / known secret, an e-mail, credentials in it, or the other data shapes the policy cannot name from the address alone (an embedded address, an auth code).
    if (!taint) {
      const dest = facts.destinationUrl ?? facts.url ?? ''
      let reason: string | undefined
      try {
        reason = urlCarriesData(new URL(dest), { fromLink: false })
      } catch {
        reason = 'unparsable'
      }
      const real = reason === 'card' || reason === 'secret' || reason === 'email' || reason === 'credentials' || reason === 'unparsable' || reason === undefined || this.g.guard.holdsSecret?.(dest) === true
      if (!real) return
    }
    let s = this.dirtySites.get(run)
    if (!s) this.dirtySites.set(run, (s = new Set()))
    s.add(site)
  }
  /**
   * R101 SECFIX3 (B2): per run, the sites the agent put text (or a file) into through ANY tab, as the keys of that site (noteWrittenSite). Pages of one site share cookies, storage, channels and workers, so what one tab of a site
   * was given can be handed to any other tab of it: a site written into is not "clean" in any tab, for the rest of the run (a navigation, a reload or another tab never resets it). '*' = a write whose page is unknown.
   */
  private readonly writtenSites = new WeakMap<Run, Set<string>>()
  /** R101 SECFIX3: per run and tab, the site keys the agent acted on in that tab (the page of an opener is judged by them). */
  private readonly tabSiteKeys = new WeakMap<Run, Map<TabId, Set<string>>>()
  /** R101 SECFIX3 (B2): per run, the tab a page-opened tab (window.open, a link with a target) was opened from: it inherits the opener's state. */
  private readonly openers = new WeakMap<Run, Map<TabId, TabId>>()
  /** The keys one page's site goes by: the delivery key (registrable domain, the exact host on a tenant / user-content platform: the one the egress judge uses for the same-site delivery) AND the registrable domain, which is how the sentinel's record names the page: never fewer pages than either notion. */
  private siteKeysOf(url: string | undefined): string[] {
    const keys = [deliveryKeyOf(url), etldPlusOne(url)].filter((k) => k.length > 0)
    return keys.length > 0 ? [...new Set(keys)] : ['*']
  }
  private noteWrittenSite(run: Run, tabId: TabId, url: string | undefined): void {
    const keys = this.siteKeysOf(url)
    let s = this.writtenSites.get(run)
    if (!s) this.writtenSites.set(run, (s = new Set()))
    for (const k of keys) s.add(k)
    this.noteTabSite(run, tabId, url)
  }
  private noteTabSite(run: Run, tabId: TabId, url: string | undefined): void {
    let m = this.tabSiteKeys.get(run)
    if (!m) this.tabSiteKeys.set(run, (m = new Map()))
    const set = m.get(tabId) ?? new Set<string>()
    for (const k of this.siteKeysOf(url)) set.add(k)
    m.set(tabId, set)
  }
  /** R101 SECFIX3: a tab a page opened (act's openedTabs: the action ran on `opener`, whose page was `openerUrl`) inherits the opener's state from now on. */
  private noteOpener(run: Run, popup: TabId, opener: TabId | undefined, openerUrl: string | undefined): void {
    if (!opener || opener === popup) return
    let m = this.openers.get(run)
    if (!m) this.openers.set(run, (m = new Map()))
    m.set(popup, opener)
    if (openerUrl) this.noteTabSite(run, opener, openerUrl)
  }
  private siteWritten(run: Run, site: string): boolean {
    const w = this.writtenSites.get(run)
    return !!w && (w.has('*') || (!!site && w.has(site)))
  }
  /** Has the agent put text or a file into a page of this site (any tab) during this run? (the sentinel's page-less path asks it.) */
  siteTouched(run: Run | undefined, site: string): boolean {
    return !run || this.siteWritten(run, site) || !!(site && this.dirtySites.get(run)?.has(site))
  }
  /**
   * SORT1: the tab holds nothing the agent wrote except, at most, the person's OWN search words typed into a search box (whole words their message said, no e-mail, no long number, no code). Page choices (a native select, a
   * check box, a radio) write nothing of the agent's. Anything else it did in the tab (another field's text, a key, a vault fill, a file, a drag) = no. Unknown tab / no record = nothing written.
   */
  tabCleanForChoice(run: Run | undefined, tabId: TabId, step?: ActionFacts): boolean {
    if (!run) return false
    const rec = this.tabWrites.get(run)?.get(tabId)
    if (!rec || rec.free !== true) return true
    if (rec.otherFree === true) return false
    // the choice step itself was recorded before the guard decides (noteTabWrite runs at the classifier's allow point): the option text it picked sits last in the lists and is not something the agent wrote
    const typed = rec.typed.slice()
    const search = rec.search.slice()
    if (step) {
      const own = typedStrings(step)
      for (let i = own.length - 1; i >= 0; i--) {
        if (typed[typed.length - 1] === own[i]) typed.pop()
        if (search[search.length - 1] === own[i]) search.pop()
      }
    }
    const texts = typed.filter((t) => t.trim().length >= 3).slice(-8)
    if (texts.length === 0) return typed.length === 0 // only short words (vetted when typed) or plain Enters of a search box: nothing the agent wrote besides the person's words
    return searchTextsAreOwn({ searchBox: texts.every((t) => search.includes(t)), texts, userMessages: run.userMessages }) && typed.every((t) => t.trim().length < 3 || search.includes(t))
  }
  tabClean(run: Run | undefined, tabId: TabId, site: string): boolean {
    if (!run) return false
    if (this.tabWrites.get(run)?.get(tabId)?.written === true) return false
    if (this.siteTouched(run, site)) return false
    // a tab a page opened from a tab that is not clean (nor its site) is not clean: the opener hands it what it holds (window.open, a channel, shared storage)
    const seen = new Set<TabId>([tabId])
    for (let o = this.openers.get(run)?.get(tabId); o !== undefined && !seen.has(o); o = this.openers.get(run)?.get(o)) {
      seen.add(o)
      if (this.tabWrites.get(run)?.get(o)?.written === true) return false
      for (const k of this.tabSiteKeys.get(run)?.get(o) ?? []) if (this.siteTouched(run, k)) return false
    }
    return true
  }
  /**
   * R101 CARD4 (rule 3 / 5): nothing the agent put into this tab carries data read on another site, another account, the vault or a local file (the person's own
   * words and the tab's own site's text carry no restriction), and it was not reached by an address that carried data. (tabClean above stays CARD3's stricter
   * "nothing written at all": the classifier's own pass uses it, and an input's EFFECT is decided by the question model, not by cleanliness.)
   */
  tabNoForeign(run: Run | undefined, tabId: TabId, site: string): boolean {
    if (!run) return false
    if (site && this.dirtySites.get(run)?.has(site)) return false
    return this.askGate.tabForeign(run, tabId, site).length === 0
  }
  /** R101 CARD5: nothing foreign was put into ANY tab of the run (and no data-carrying address was opened): a request nobody can attribute to a tab cannot carry foreign data. */
  runNoForeign(run: Run | undefined): boolean {
    if (!run) return false
    return this.askGate.runHasNoForeign(run) && (this.dirtySites.get(run)?.size ?? 0) === 0
  }
  /** R101 CARD4: the foreign labels of what the agent put into this tab (and 'address' when it arrived by a data-carrying address). */
  tabForeign(run: Run | undefined, tabId: TabId | undefined, site: string): string[] {
    if (!run || !tabId) return []
    const out = this.askGate.tabForeign(run, tabId, site)
    return site && this.dirtySites.get(run)?.has(site) ? [...out, 'address'] : out
  }
  /**
   * R101 CARD11: everything this action carries that was read on another place is a SHORT TITLE (a product name) typed into a SEARCH box, or sits under a search parameter of the address: the one thing the
   * comparison flows the task names let through (policy/ask-model.ts `titleOnly`). A price, a passage, text typed into any other field, a connector call: never.
   */
  private searchTitleOnly(run: Run, facts: ActionFacts, destUrl: string | undefined, toOrigin: string, profileId: ProfileId): boolean {
    if (facts.connector) return false
    const foreign = (v: string): boolean => this.labelsOf(run.id, v, toOrigin, profileId).length > 0
    const typed = askTyped(facts).filter(foreign)
    const addr = (destUrl ? addressValues(destUrl) : []).filter(foreign)
    if (typed.length + addr.length === 0) return false
    if (![...typed, ...addr].every((v) => isSearchTitle(v))) return false
    if (typed.length > 0 && !quietContext(facts)) return false
    if (addr.length > 0 && !searchAddress(destUrl, addr)) return false
    return true
  }
  /** R101 CARD11: the same for a page's own held request: what was typed in this tab that carries foreign labels was all typed into a search box and is a short title. */
  private tabSearchTitle(run: Run, tabId: TabId, toOrigin: string, profileId: ProfileId): boolean {
    const rec = this.tabWrites.get(run)?.get(tabId)
    if (!rec) return false
    const foreign = rec.typed.filter((t) => this.labelsOf(run.id, t, toOrigin, profileId).length > 0)
    return foreign.length > 0 && foreign.every((t) => rec.search.includes(t) && isSearchTitle(t))
  }
  /** R101 CARD11: what this step typed (and, for an Enter in a search box, what the box holds) for the trial (quarantine/trial-facts.ts typedExplainsTaint). */
  private searchTypedFor(run: Run, facts: ActionFacts): { searchTyped?: NonNullable<QuarantineContext['searchTyped']> } {
    const texts = [...askTyped(facts), ...(facts.kind === 'press' && facts.tabId ? this.tabTyped(run, facts.tabId) : [])].filter((t) => t.trim().length >= 3).slice(-8)
    if (texts.length === 0) return {}
    return { searchTyped: { texts, userMessages: run.userMessages, searchBox: quietContext(facts), flowOk: (from, to) => flowIsNamed([from], to, this.askGate.clearance(run), undefined, true) } }
  }
  /** R101 CARD11: for the sentinel: the texts typed in this tab (the last eight), and whether ALL of them went into search boxes. */
  tabSearchTyped(run: Run | undefined, tabId: TabId): NonNullable<QuarantineContext['searchTyped']> | undefined {
    const rec = run ? this.tabWrites.get(run)?.get(tabId) : undefined
    if (!run || !rec) return undefined
    const texts = rec.typed.filter((t) => t.trim().length >= 3).slice(-8)
    if (texts.length === 0) return undefined
    return { texts, userMessages: run.userMessages, searchBox: texts.every((t) => rec.search.includes(t)), flowOk: (from, to) => flowIsNamed([from], to, this.askGate.clearance(run), undefined, true) }
  }
  /**
   * GUARD FIX31 (R9-03, R9-01 egress part) RULED 11 Dec 2026 by the team: per run, tab and field, the value the agent has TYPED into it while the run held something not proven public (what the egress stage
   * judges as the field's ACCUMULATED value: pieces "DE", "89", "37" are judged as "DE8937"). A fill sets the value; a type or a printable key press appends; a click, a key that enters no character, a navigation
   * (another address) or a step on the tab that is not typing forgets it; nothing is kept while the run holds nothing. Written at the allow point, taken back when the step does not run.
   */
  private readonly fieldTyped = new WeakMap<Run, Map<string, { url: string; value: string }>>()
  private fieldTypedValue(run: Run, facts: ActionFacts, field: string): string {
    const e = facts.tabId ? this.fieldTyped.get(run)?.get(`${facts.tabId}|${field}`) : undefined
    return e && e.url === (facts.url ?? '') ? e.value : ''
  }
  /** GUARD FIX31: the value each field the step types into holds AFTER it, where the agent had already typed into it (a piece alone is judged with the step's own strings). */
  private accumulatedTyped(run: Run, facts: ActionFacts, args?: unknown): string[] {
    const out: string[] = []
    for (const piece of typedPiecesOf(facts, clearOf(args))) {
      if (piece.replaces) continue
      const prior = this.fieldTypedValue(run, facts, piece.field)
      if (prior.length > 0) out.push((prior + piece.text).slice(-2000))
    }
    return out
  }
  private noteFieldTyped(run: Run, facts: ActionFacts, args?: unknown): () => void {
    const tab = facts.tabId
    if (!tab) return () => {}
    let m = this.fieldTyped.get(run)
    if (!m) this.fieldTyped.set(run, (m = new Map()))
    const prefix = `${tab}|`
    const before = [...m].filter(([k]) => k.startsWith(prefix))
    for (const [k] of before) m.delete(k)
    const pieces = run.privacy.holds ? typedPiecesOf(facts, clearOf(args)) : []
    for (const piece of pieces) {
      const old = before.find(([k]) => k === `${prefix}${piece.field}`)?.[1]
      const prior = !piece.replaces && old && old.url === (facts.url ?? '') ? old.value : ''
      m.set(`${prefix}${piece.field}`, { url: facts.url ?? '', value: (prior + piece.text).slice(-2000) })
    }
    if (pieces.length > 0) for (const [k, v] of before) if (!m.has(k) && v.url === (facts.url ?? '') && !pieces.some((x) => x.replaces && `${prefix}${x.field}` === k)) m.set(k, v) // another field of the same tab keeps its value while a field is typed into
    const map = m
    return () => {
      for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k)
      for (const [k, v] of before) map.set(k, v)
    }
  }
  /** SEARCH2: the search form of the page, as the last step on a control of it saw it (per run and tab); an address counts as a search only when this page's own form would produce it */
  private readonly pageSearches = new WeakMap<Run, Map<TabId, { page: string; action: string; param: string }>>()
  private pageSearchFor(run: Run, f: ActionFacts): { pageSearch?: { page: string; action: string; param: string } } {
    if (!f.tabId) return {}
    let m = this.pageSearches.get(run)
    if (!m) this.pageSearches.set(run, (m = new Map()))
    const seen = pageSearchOf(f)
    if (seen) m.set(f.tabId, seen)
    const have = m.get(f.tabId)
    return have ? { pageSearch: have } : {}
  }
  /** ASK6 F1: the agent put something other than typed text into that tab (vault fill, file, choice, drag); an unknown run = true (the stricter reading). */
  tabNonText(run: Run | undefined, tabId: TabId): boolean {
    if (!run) return true
    return this.tabWrites.get(run)?.get(tabId)?.nonText === true
  }
  /** STRICT9: the short search words (letters only, in a search box, whole words of the person's message) the agent typed into that tab; they are NOT in tabTyped (the typed list keeps 4 characters and more). */
  tabShortOwn(run: Run | undefined, tabId: TabId): readonly string[] {
    return (run ? this.tabWrites.get(run)?.get(tabId)?.shortOwn : undefined) ?? []
  }
  tabTyped(run: Run | undefined, tabId: TabId): readonly string[] {
    return (run ? this.tabWrites.get(run)?.get(tabId)?.typed : undefined) ?? []
  }
  /**
   * STRICT2 (SEC-D7): every text the agent typed into ANY tab of the run (the word list an address is checked against), or null when the run cannot use the rule: an unknown run, a write that handed a page something that is not typed
   * text (a vault fill, a file, a choice, a drag), or any typed text that holds an e-mail address, a number of 7+ digits or a digits-only code (a hashed e-mail / phone or a one-time code is the carrier a word check cannot see).
   */
  runOwnWords(run: Run | undefined): readonly string[] | null {
    if (!run) return null
    const out: string[] = []
    for (const rec of this.tabWrites.get(run)?.values() ?? []) {
      if (rec.nonText === true) return null
      for (const t of rec.typed) {
        if (typedTextUnsafeForPassive(t)) return null
        out.push(t)
      }
    }
    return out
  }
  /**
   * R101 CARD19 (D1): per run and tab, the text the agent put into that tab through input steps that were ALLOWED (a rule, the plan card, the person's yes or a safety clearance: recorded at the allow point, after
   * every check and every question, never before), with the registrable site of the page it was typed on. A denied, refused, cancelled or never-run input is not here; nor is a vault fill (typedStrings is empty
   * for it) or a text the scrubber holds as a secret. The egress judge reads it to tell the SAME site's own save of that text (the delivery of the input) from data going elsewhere. The array is live: the quarantine
   * context of a step keeps a reference to it.
   */
  private readonly allowedInputs = new WeakMap<Run, Map<TabId, AllowedInput[]>>()
  allowedInputOf(run: Run | undefined, tabId: TabId | undefined): AllowedInput[] {
    if (!run || !tabId) return []
    let m = this.allowedInputs.get(run)
    if (!m) this.allowedInputs.set(run, (m = new Map()))
    let a = m.get(tabId)
    if (!a) m.set(tabId, (a = []))
    return a
  }
  private noteAllowedInput(run: Run, facts: ActionFacts): AllowedInput[] {
    const added: AllowedInput[] = []
    if (!facts.tabId || facts.effect !== 'write' || !TAB_WRITING_KINDS.has(facts.kind) || facts.kind === 'vault_fill' || facts.kind === 'upload') return added
    const site = deliveryKeyOf(facts.url ?? facts.origin) // R101 SECFIX2: the registrable domain, the exact host on a tenant platform (matches the egress judge's key)
    if (!site) return added
    const a = this.allowedInputOf(run, facts.tabId)
    // R101 REGFIX-A (R2): a block of several cells / lines (grid_write, a pasted table, a paragraph) is recorded cell by cell: an editor saves each cell as a string of its own
    for (const text of deliverableStrings(facts)) {
      if (this.g.guard.holdsSecret?.(text) === true || a.some((x) => x.site === site && x.text === text)) continue
      const entry = { site, text }
      a.push(entry)
      added.push(entry)
      if (a.length > MAX_ALLOWED_INPUT) a.shift()
    }
    // R101 ENGINE8H: the whole text typed (also what looks like a secret: it is masked when shown), for the Send question and its digest
    const bodies = this.typedBodyOf(run, facts.tabId)
    for (const raw of [facts.text, ...(facts.fields ?? []).map((x) => x.text)]) {
      if (typeof raw !== 'string' || raw.trim().length < 4 || bodies.some((x) => x.site === site && x.text === raw.slice(0, 20000))) continue
      bodies.push({ site, text: raw.slice(0, 20000), ...(added.find((e) => e.text === raw.slice(0, 400)) ? { ref: added.find((e) => e.text === raw.slice(0, 400))! } : {}) })
      if (bodies.length > MAX_ALLOWED_INPUT) bodies.shift()
    }
    return added
  }
  /** R101 SECFIX2: take the entries a step added back out of the live record of its tab (in place: the quarantine context of a step keeps a reference to the array). An entry an earlier successful step already put there was not added by this one and stays. */
  private forgetAllowedInput(run: Run, tabId: TabId | undefined, entries: ReadonlyArray<AllowedInput>): void {
    const a = this.allowedInputOf(run, tabId)
    for (const e of entries) {
      const i = a.indexOf(e)
      if (i >= 0) a.splice(i, 1)
    }
    const bodies = this.typedBodyOf(run, tabId)
    for (let i = bodies.length - 1; i >= 0; i--) if (bodies[i]!.ref && entries.includes(bodies[i]!.ref!)) bodies.splice(i, 1)
  }
  private readonly typedBodies = new WeakMap<Run, Map<TabId, TypedBody[]>>()
  private typedBodyOf(run: Run, tabId: TabId | undefined): TypedBody[] {
    if (!tabId) return []
    let m = this.typedBodies.get(run)
    if (!m) this.typedBodies.set(run, (m = new Map()))
    let a = m.get(tabId)
    if (!a) m.set(tabId, (a = []))
    return a
  }
  /** R101 W-EFFECTS: per run, what each control turned out to do ("local" / "causes submit_form"), and the "can't check here" answers. */
  private readonly effectMemory = new EffectMemory()
  /** R101 W-EFFECTS: guarded inputs whose hold could not arm (their next dispatch asks the "can't check" question instead). */
  private readonly guardFellBack = new WeakMap<Run, Set<string>>()

  /**
   * R101 DLGATE: the download event of an agent-held tab is judged ONCE, with the real file name and site (policy/download-decision.ts: the same table and rule as a typed address), by the run's own policy:
   * the person's saved and task rules, the mode and the plan's sites. A download click the person already approved (asked and yes, within two minutes, same tab) is not asked a second time for the same
   * file: the event asks again only when the real name is of a STRICTER class than what the click was approved as (the stricter wins).
   */
  private readonly downloadApproved = new WeakMap<Run, Map<TabId, { at: number; cls: DownloadClass; address?: string; sid?: string }>>()
  /**
   * CREDIT16: the identity of the last step that is (or becomes) a file download, by tab: the file event it starts is judged OUTSIDE that step's scope, so it must be told whose re-check it is (the sid and the re-check
   * marker), or it is priced as a second step. Covers the download TOOL (file_write facts, which noteDownloadApproved skips) and a click alike; asked-and-allowed or allowed by rule.
   */
  private readonly downloadStepSid = new WeakMap<Run, Map<TabId, { sid: string; at: number }>>()
  /** CREDIT18: the RUN's one pending download owner (the file event often names another tab than the step's, or the step has no tab at all): used when the per-tab match misses; consumed once; two minutes. */
  private readonly downloadOwner = new WeakMap<Run, { sid: string; at: number }>()
  noteDownloadStep(run: Run, tabId: TabId | undefined): void {
    const sid = stepId()
    if (sid === undefined) {
      run.dlMissed++ // CREDIT20: a download step whose identity was unreadable where it was noted
      this.recordDl(run, { site: 'note', owner: 'none', why: 'no_sid_at_note', kind: 'step' })
      return
    }
    run.dlNoted++
    this.dlAnyOtherRun = true
    const at = this.g.now()
    this.downloadOwner.set(run, { sid, at })
    if (!tabId) return
    let m = this.downloadStepSid.get(run)
    if (!m) this.downloadStepSid.set(run, (m = new Map()))
    m.set(tabId, { sid, at })
  }
  /** The owner of a file event (its step's sid), found by the tab first and by the run otherwise; taken once. */
  /**
   * CREDIT19: a download step is met by TWO events of the browser, each judged outside the step's scope: the navigation of kind `download` (run-manager onPageNavigation: the step decision that was the unsigned, charged one in the real
   * app) and the file event (judgeDownloadEvent, a cut build's `later`). Each CHANNEL takes the owner once ('nav', 'file'); the owner is gone when both did, or after two minutes.
   */
  private readonly downloadChannels = new WeakMap<Run, Map<string, Set<string>>>()
  /** CREDIT21: the file events of one download item (its own address) after its owner was taken: the same item is judged again with the same identity. */
  private readonly downloadItems = new WeakMap<Run, Map<string, { sid: string; at: number }>>()
  takeDownloadOwner(run: Run, tabId: TabId, channel: 'nav' | 'file' = 'file'): string | undefined {
    const now = this.g.now()
    const used = this.downloadChannels.get(run)
    const fresh = (x: { sid: string; at: number } | undefined): string | undefined => (x && now - x.at <= 120000 && !used?.get(x.sid)?.has(channel) ? x.sid : undefined)
    const approved = this.downloadApproved.get(run)?.get(tabId)
    const sid = fresh(approved?.sid !== undefined ? { sid: approved.sid, at: approved.at } : undefined) ?? fresh(this.downloadStepSid.get(run)?.get(tabId)) ?? fresh(this.downloadOwner.get(run))
    if (sid === undefined) return undefined
    let m = this.downloadChannels.get(run)
    if (!m) this.downloadChannels.set(run, (m = new Map()))
    const set = m.get(sid) ?? new Set<string>()
    set.add(channel)
    m.set(sid, set)
    if (m.size > 32) m.delete(m.keys().next().value as string)
    if (set.has('nav') && set.has('file')) {
      for (const [k, v] of this.downloadStepSid.get(run) ?? []) if (v.sid === sid) this.downloadStepSid.get(run)!.delete(k) // every record of the owner: both events of the step were met
      if (this.downloadOwner.get(run)?.sid === sid) this.downloadOwner.delete(run)
    }
    return sid
  }
  /** The step was asked and approved as a download: remember the class its address showed (an address with no readable type = plain). */
  noteDownloadApproved(run: Run, facts: ActionFacts): void {
    if (!facts.tabId) return
    let m = this.downloadApproved.get(run)
    if (!m) this.downloadApproved.set(run, (m = new Map()))
    const raw = facts.destinationUrl ?? facts.target?.href ?? facts.target?.formAction
    let cls: DownloadClass = 'plain'
    try {
      const u = raw ? new URL(raw, facts.target?.frameUrl ?? facts.url) : undefined
      if (u && /^https?:$/.test(u.protocol)) cls = downloadClassOfName(decodeURIComponent(u.pathname.replace(/\/+$/, '').split('/').pop() ?? ''))
    } catch {
      cls = 'plain'
    }
    let address: string | undefined
    try {
      address = raw ? new URL(raw, facts.target?.frameUrl ?? facts.url).href.split('#')[0] : undefined
    } catch {
      address = undefined
    }
    const sid = stepId() // CREDIT15: the step that was asked and allowed: the file event it starts is the same step again (priced once)
    m.set(facts.tabId, { at: this.g.now(), cls, ...(address ? { address } : {}), ...(sid !== undefined ? { sid } : {}) })
  }
  /**
   * EXE1 (founder order 13 Dec 2026): a program file (the existing executable class) the person ASKED for, in an ATTENDED run in their own interactive posture, is ONE locked question with the program's own strong
   * reason instead of a dead-end Block. Only the executable-download floor as the SOLE reason is lifted, by code (the same test as the file event's, both forms: the cut build's server answer carries the same code); a
   * person's or organisation's Block, a saved Block, read-only, an unattended run (schedule, skill, outside-app lease, read-only posture) and every other floor stay Blocks. The answer is never remembered: the verdict
   * stays locked and keeps the floor's rule id, so no task Allow, Always, learned answer or website rule can lower it (the question model and learning only look at Acira's default ids).
   */
  /** EXE2: an attended run in the person's own interactive posture: a chat agent run (not a schedule / external agent), no outside-app lease, not read-only. */
  private attendedInteractive(run: Run): boolean {
    return run.principal.kind === 'agent' && !run.leasePatterns && run.posture !== 'read_only'
  }
  /** ORDER4: Acira's own untouched plan row "Pay or buy: Block" on an order-like submit with no money evidence is the locked order question (attended, interactive runs only) */
  private planOrderAsk(run: Run, facts: ActionFacts, v: Verdict): Verdict {
    if (v.decision !== 'block' || !this.attendedInteractive(run)) return v
    return orderPlanAsk(facts, v, this.g.rules.taskRulesOf?.(run.id) ?? [])
  }
  private programAsk(run: Run, facts: ActionFacts, v: Verdict): Verdict {
    if (!Dispatcher.programQuestion(facts, v) || !this.attendedInteractive(run)) return v
    return { ...v, decision: 'ask', reasonTpl: 'approval.why.program_download', locked: true }
  }
  /** EXE1: the download step is blocked by the program floor and by nothing else */
  private static programQuestion(facts: ActionFacts, v: Verdict): boolean {
    return v.decision === 'block' && v.actionClass === 'file_download' && facts.kind !== 'file_write' && isOnlyCode(v, 'floor_exec_download')
  }
  /** A run the clock started, in the posture that asks: the questions of `attendedInteractive`, with nobody to answer them. */
  private clockInteractive(run: Run): boolean {
    return nobodyToAsk(run) && !run.leasePatterns && run.posture !== 'read_only'
  }
  /**
   * RULED 25 Dec 2026 (review round, finding 14): R2 covers every step a chat run would ASK about. Is this Block of a clock-started run one that a chat run of the same task turns into a question (a program to download, the
   * order question on Acira's own untouched plan row, the small card for the person's own "only these sites")? Then the step ends the run as "needs you" instead of being refused while the run goes on.
   * The Block itself is NOT turned into a question here: the step stays refused whatever this answers (it only decides whether the run stops), so nothing after this point can let it through.
   */
  private chatWouldAsk(run: Run, facts: ActionFacts, v: Verdict): boolean {
    if (v.decision !== 'block' || !this.clockInteractive(run)) return false
    if (Dispatcher.programQuestion(facts, v) || orderPlanAsk(facts, v, this.g.rules.taskRulesOf?.(run.id) ?? []).decision === 'ask') return true
    if (this.siteRulesThatStop(run, v).length === 0) return false
    const where = facts.destinationUrl ?? facts.target?.href
    return this.ruleCardSites(run, where ? [where] : []).length > 0
  }
  /** RULED 25 Dec 2026 (R2): a step of a run nobody watches that needs the person: not done, one notice, the row says why, and the run stops here ("needs you"; `away`: only the safety check was missing). */
  private heldForPerson(st: CallState, ruleIds: readonly string[], message?: string): ToolResult {
    const run = st.run
    const away = onlyAwayRules(ruleIds)
    st.stepVerdict = 'block'
    st.decidedBy = 'rule'
    st.ruleIds = [...new Set([UNATTENDED_RULE, ...ruleIds])]
    if (!away) noteUnattendedOnce(run, (e) => this.g.ledger.emit(run, e as never)) // one notice per run, shared with a hand-off nobody could take (runtime/unattended.ts); not for a check that was away: it says "needed your OK"
    const held = this.finish(st, toolErr('blocked_by_policy', message ?? (away ? AWAY_UNATTENDED_MESSAGE : UNATTENDED_ASK_MESSAGE)), { delivery: 'not_sent' })
    this.g.needsPerson?.(run, away)
    return held
  }
  /**
   * DL9: ONE informed question per file. A download step whose address already shows a risky kind (an archive, a web page, a document with macros...) is asked ONCE, here, with the kind's own reason
   * (the person is told it can run code or carry it); the file event then does not ask again for the same kind (noteDownloadApproved + the gate's covered flag). A person's own rule keeps its words.
   */
  private informedDownloadWhy(facts: ActionFacts, verdict: Verdict, tpl: string): string {
    if (verdict.actionClass !== 'file_download' || facts.kind === 'file_write' || !/^(?:why\.default\.|c1\.)/.test(tpl)) return tpl
    try {
      const raw = facts.destinationUrl ?? facts.target?.href
      const u = raw ? new URL(raw, facts.target?.frameUrl ?? facts.url) : undefined
      if (u && /^https?:$/.test(u.protocol)) {
        const name = decodeURIComponent(u.pathname.replace(/\/+$/, '').split('/').pop() ?? '')
        if (downloadClassOfName(name) !== 'plain') return downloadWhyTplOfName(name) // DL11: an archive has its own reason; DL9: a kind Acira cannot tell says so
      }
    } catch {
      /* unreadable address: the ordinary reason */
    }
    return tpl
  }
  judgeDownloadEvent(run: Run | undefined, tabId: TabId, d: DownloadEventFacts): (DownloadJudgement & { approvedEarlier?: boolean; approvedAddress?: string }) | undefined {
    if (!run) return undefined
    const g = this.g
    const input = (f: ActionFacts): PolicyInput => ({
      facts: { ...f, tabId },
      runId: run.id,
      homeProfileId: run.home.profileId,
      posture: run.posture,
      scopeOrigins: [...run.scopeOrigins],
      ...(run.visitedOrigins.size > 0 ? { visitedOrigins: [...run.visitedOrigins] } : {}),
      ...(run.planOrigins.size > 0 && run.principal.kind === 'agent' && !run.leasePatterns && run.cardApplied && !run.readingPlan ? { planOrigins: [...run.planOrigins] } : {}),
      ...(run.planOrigins.size > 0 ? { sensitiveAllowedOrigins: [...run.planOrigins] } : {}),
      userMessages: run.userMessages,
      grants: g.grants,
      now: g.now(),
      ...(run.userOrigins.size > 0 ? { userOrigins: [...run.userOrigins] } : {}),
    })
    if (GUARD_CUT) return this.judgeDownloadCut(run, tabId, d, input) // CUT5
    { const own = this.dlOwnerDetail(run, tabId, 'file', false); this.recordDl(run, { site: 'file', owner: own.owner, why: own.why, kind: 'file' }) } // CREDIT20: the uncut file event is the local lattice (no server decision): recorded for the trace only
    const j0 = judgeDownload((i) => g.policy.evaluate(i), input, d)
    // R101 land3 (kept): a dangerous file the agent STARTED is held for the person's OK at the event (journey P3-3, the executable card). Only the floor Block (no saved Block, no read-only, no mode) is answered by that
    // question; every other Block (a saved rule, read-only) is final and cancels the file.
    const j = this.programFile(run, j0)
    const earlier = this.downloadApproved.get(run)?.get(tabId)
    if (earlier && g.now() - earlier.at <= 120000) {
      this.downloadApproved.get(run)?.delete(tabId)
      if (j.decision === 'ask' && downloadClassRank(j.cls) <= downloadClassRank(earlier.cls)) return { ...j, decision: 'allow', approvedEarlier: true, ...(earlier.address ? { approvedAddress: earlier.address } : {}) }
    }
    return j
  }

  /**
   * CUT5: the download judge of a cut build. The browser's event is synchronous: the file is HELD at once (ask), never let go before a decision. The server's step decision on the same facts
   * (`later`) then gives what the uncut judge gave at the event: the dangerous-type floor first, on the device (a dangerous file is never softer than a Block, whatever the server says: only the
   * floor's own question, as the uncut build), then the floor-only question and the approval given at the click (downloadAfter, the same code as the uncut tail). The server away = its strict answer.
   */
  private judgeDownloadCut(run: Run, tabId: TabId, d: DownloadEventFacts, input: (f: ActionFacts) => PolicyInput): DownloadJudgement & { approvedEarlier?: boolean; later?: Promise<DownloadJudgement & { approvedEarlier?: boolean; approvedAddress?: string }> } {
    const built = downloadFactsOf(d)
    if (!built) return this.downloadAfter(run, tabId, { decision: 'ask', ruleIds: [], reasonTpl: 'why.default.file_download', cls: 'keep', site: '', fileName: baseName(d.fileName ?? '') })
    const cls = downloadClassOfName(built.fileName)
    const of = (v: Pick<Verdict, 'decision' | 'ruleIds' | 'reasonTpl' | 'reasonCodes'>): DownloadJudgement => ({ decision: cls === 'dangerous' ? 'block' : v.decision, ruleIds: v.ruleIds, ...(v.reasonCodes ? { reasonCodes: v.reasonCodes } : {}), reasonTpl: v.reasonTpl, cls, site: built.site, fileName: built.fileName })
    const strict = of({ decision: 'ask', ruleIds: [], reasonTpl: 'why.default.file_download' })
    // CREDIT15 / 18: a file event of a step the person already allowed (same tab, else the run's pending download owner, within two minutes) is that step's re-check, not a second step: it carries the step's identity and the re-check marker
    let own = this.dlOwnerDetail(run, tabId, 'file', true)
    // CREDIT21: the browser judges the SAME download more than once (the item's start, then the tool's retry of the same address after the person's yes): every judgment of that item (its own address) within two
    // minutes carries the owner's identity. Only the item's own address: a different file finds no owner here and is priced / asked as before.
    const itemKey = d.downloadUrl ? d.downloadUrl.split('#')[0]!.slice(0, 600) : undefined
    let items = this.downloadItems.get(run)
    if (own.sid !== undefined && itemKey !== undefined) {
      if (!items) this.downloadItems.set(run, (items = new Map()))
      items.set(itemKey, { sid: own.sid, at: this.g.now() })
      if (items.size > 8) items.delete(items.keys().next().value as string)
    } else if (own.sid === undefined && itemKey !== undefined) {
      const same = items?.get(itemKey)
      if (same && this.g.now() - same.at <= 120000) own = { sid: same.sid, owner: 'tab', why: 'same_item' }
    }
    this.recordDl(run, { site: 'cut', owner: own.owner, why: own.why, kind: 'file' })
    const ownerSid = own.sid
    const decide = ownerSid !== undefined ? () => asRecheckOf(ownerSid, () => this.stepVerdict(input(built.facts), run, 'cut')) : () => this.stepVerdict(input(built.facts), run, 'cut')
    const later = decide().then(
      (v) => this.downloadAfter(run, tabId, of(v)),
      () => this.downloadAfter(run, tabId, strict),
    )
    return { ...strict, decision: 'ask', later }
  }
  /**
   * A file that is a program, blocked by the program floor and nothing else. EXE2 (E1): only an attended, interactive run is asked about it; every other run keeps the Block.
   * RULED 25 Dec 2026 (review round, finding 14): in a run the clock started the Block stays, and the judgement says that the person was needed (the run then ends there).
   */
  private programFile(run: Run, j0: DownloadJudgement): DownloadJudgement {
    if (j0.decision !== 'block' || j0.cls !== 'dangerous' || !isOnlyCode(j0, 'floor_exec_download')) return j0
    if (this.attendedInteractive(run)) return { ...j0, decision: 'ask' }
    return this.clockInteractive(run) ? { ...j0, needsPerson: true } : j0
  }
  /** CUT5: the uncut judge's tail (judgeDownloadEvent above) for an answer that came later. */
  private downloadAfter(run: Run, tabId: TabId, j0: DownloadJudgement): DownloadJudgement & { approvedEarlier?: boolean; approvedAddress?: string } {
    const g = this.g
    const j = this.programFile(run, j0)
    const earlier = this.downloadApproved.get(run)?.get(tabId)
    if (earlier && g.now() - earlier.at <= 120000) {
      this.downloadApproved.get(run)?.delete(tabId)
      if (j.decision === 'ask' && downloadClassRank(j.cls) <= downloadClassRank(earlier.cls)) return { ...j, decision: 'allow', approvedEarlier: true, ...(earlier.address ? { approvedAddress: earlier.address } : {}) }
    }
    return j
  }

  /**
   * FIX24 (R7-01, ruled by the team): the one-use allowance of a GET form of page-offered choices (runtime/form-allowance.ts). Armed at the allow point of the agent's step on a control of the form; the page's FIRST navigation of
   * that tab takes it (whatever happens to that navigation); the tab's next step replaces or clears it; it adds no time of its own (it can lift only the "page submitted by itself" check, which looks no further back than LATE_EFFECT_MS).
   */
  private readonly formAllowances = new WeakMap<Run, Map<TabId, { a: FormAllowance; at: number }>>()
  private armFormAllowance(run: Run, facts: ActionFacts): void {
    if (!facts.tabId) return
    let m = this.formAllowances.get(run)
    const a = allowanceOf(facts)
    if (!a) {
      m?.delete(facts.tabId)
      return
    }
    if (!m) this.formAllowances.set(run, (m = new Map()))
    m.set(facts.tabId, { a, at: this.g.now() })
  }
  /** The tab's allowance, removed: called for EVERY navigation event of the tab, so one use is one navigation, covered or not. */
  takeFormAllowance(run: Run | undefined, tabId: TabId): { a: FormAllowance; at: number } | undefined {
    const m = run ? this.formAllowances.get(run) : undefined
    const x = m?.get(tabId)
    if (x) m!.delete(tabId)
    return x
  }
  /**
   * Does the taken allowance cover this page navigation? ALL must hold: within the window of the "page submitted by itself" check; the destination is the form's own action address (same origin AND path) with a query of the form's own
   * fields and offered values (form-allowance.ts `covers`; the method, when the host tells it, GET); that site is one of the task's sites; nothing the agent typed or pasted is in the tab; the page is not held (a mark on its site, a private page,
   * the person holding the tab, an open quarantine case). The caller applies it only to a destination whose own classification is an Allow (it never lifts an Ask of the address check).
   */
  formAllowanceCovers(run: Run | undefined, tabId: TabId, taken: { a: FormAllowance; at: number } | undefined, destUrl: string, method?: string): boolean {
    if (!run || !run.isLive() || !taken || this.g.now() - taken.at > LATE_EFFECT_MS) return false
    if (!formCovers(taken.a, destUrl, method)) return false
    const dest = originOf(destUrl)
    if (!dest || !/^https?:\/\//i.test(dest) || !(run.scopeOrigins.has(dest) || run.visitedOrigins.has(dest))) return false
    if (this.tabWrites.get(run)?.get(tabId)?.free === true) return false
    if (siteMarked(run, integritySiteOf(dest)) || run.privateTabs.has(tabId) || personHoldsTab(run, tabId) || run.blockers.quarantine > 0) return false
    return true
  }

  /**
   * R101 W-EFFECTS (row 12, timed / scripted submits): a state-changing request the page sends on its own shortly AFTER the agent typed, chose or dragged
   * on that tab (a countdown submit, a script that posts after a fill) is the agent's effect too. undefined = not such a case. 'allow' = the person's
   * "Submit a form" row allows it: recorded, and the tab must be re-read before the next change; 'ask' / 'block' = the sentinel holds it for the person / drops it.
   */
  lateEffectOf(run: Run | undefined, tabId: TabId, rec: { method: string; url: string; resourceType: string }): Decision | undefined {
    const last = this.lastActionOf(run, tabId)
    if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-effects] late? ${rec.method} ${rec.resourceType} last=${last?.kind ?? '-'} age=${last ? this.g.now() - last.at : '-'} late=${last?.late ?? '-'}`)
    if (!run || !last || !last.kind || !GUARD_KINDS.has(last.kind as ActionFacts['kind']) || last.kind === 'press') return undefined
    if (this.g.now() - last.at > LATE_EFFECT_MS) return undefined
    // R101 CARD: the page's own background requests to its own site after a search typed / an item added to the basket are not the agent's effect (see quietContext)
    if (this.ownSiteQuiet(run, tabId, rec)) return undefined
    const m = String(rec.method || 'GET').toUpperCase()
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
      // SEC-L2a2 (5a): a body-less GET the page sends after a debounce is a write when its address says it acts (save, update, delete, pay, send ...) or it carries what the agent typed to ANOTHER site
      if (!['xhr', 'fetch', 'other', 'image', 'ping'].includes(rec.resourceType) || !this.getActsLate(last, rec.url)) return undefined
      run.needsSnapshot.add(tabId)
      return last.late ?? 'ask'
    }
    if (!['mainFrame', 'subFrame', 'xhr', 'fetch', 'other'].includes(rec.resourceType)) return undefined
    const decision = last.late ?? 'ask'
    // WS1 (workspace editors): the person's rules ALLOW this late request, it is a background request (not a navigation: not mainFrame / subFrame) and it goes to the page's own site. It delivered
    // nothing the page does not show: the page itself did not change under the model, so it must not force a re-look by itself. Asked / dropped requests (the page was reverted or held), any
    // navigation, and requests to another site still mark the tab. What protects the model's next action is unchanged: the element check at dispatch (moved / replaced / gone) and the dialog / navigation checks.
    const backgroundSave = decision === 'allow' && ['xhr', 'fetch', 'other'].includes(rec.resourceType) && !!last.url && etldPlusOne(rec.url) !== '' && etldPlusOne(rec.url) === etldPlusOne(last.url)
    if (!backgroundSave) run.needsSnapshot.add(tabId)
    return decision
  }

  /**
   * R101 CARD: a request the page sends to ITS OWN site (same registrable domain as the page the agent acted on) within a short time after a search was typed or an item was added to the basket
   * (quietContext). The sentinel passes it without a question (no late-effect ask, no "new endpoint" probation ask); everything the classifier holds (taint, exfil shapes, other sites) is still held.
   */
  ownSiteQuiet(run: Run | undefined, tabId: TabId, rec: { method: string; url: string; resourceType: string }): boolean {
    const last = this.lastActionOf(run, tabId)
    // R101 CARD3 (cause 6): a recognised live editor (a document, a spreadsheet, a rich-text box: the probe's own registry) saves what was typed into it to its own site by itself; the typing step was decided where it
    // belongs. Holding or dropping that save leaves the editor offline ("Trying to connect"). Not a form, a code box or a chat box: those hints are not 'live'.
    if (!run || !(last?.quiet || last?.live) || !last.url) return false
    if (this.g.now() - last.at > LATE_EFFECT_MS) return false
    if (!['xhr', 'fetch', 'other', 'ping', 'image'].includes(rec.resourceType)) return false
    const site = etldPlusOne(rec.url)
    return site !== '' && site === etldPlusOne(last.url)
  }

  /**
   * R101 CARD2: what the agent last did on that tab was a search typed, the Search button or an "Add to cart" press, within the late-effect window (an Enter press right after a quiet typing keeps it).
   * The sentinel then judges the page's own calls for that action with pageOwn (quarantine/own-request.ts): another site of the same company is not, on its own, a question.
   */
  quietWindow(run: Run | undefined, tabId: TabId): boolean {
    const last = this.lastActionOf(run, tabId)
    return !!run && !!last?.quiet && this.g.now() - last.at <= LATE_EFFECT_MS
  }

  /**
   * R101 CARD13: a request the page sends NOW is the page's own background traffic, not the effect of an agent action. Facts only: the agent has acted on this tab (a recorded write: navigate, click,
   * typing, submit) and that was MORE than the effect window ago, and no tool call of the run is running at this moment. A tab with no recorded action (a fresh tab, a read-only helper, a tab
   * the agent never touched) is NOT decided here: its page load may be the effect of the open itself. The effect window is the engine's own one (LATE_EFFECT_MS).
   */
  agentQuiet(run: Run | undefined, tabId: TabId): boolean {
    // R101 R5 (rule 6): a call in flight on THIS tab, never a call of another worker on another tab: the same page gives the same answer with one worker or several
    if (!run || (run.inflightTabs.get(tabId) ?? 0) > 0) return false
    const last = this.lastActionOf(run, tabId)
    return !!last && typeof last.at === 'number' && this.g.now() - last.at > LATE_EFFECT_MS
  }

  /** A late GET that acts: the existing address lexicon of side-effect GETs, or the typed value (4+ characters) sent to another site than the page's. Same-site suggestions that carry the query stay ordinary. */
  private getActsLate(last: { url?: string; typed?: string }, url: string, shared = true): boolean {
    if (shared && sideEffectGetHints(url).length > 0) return true
    try {
      if (LATE_GET_ACTS.test(new URL(url).pathname.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())) return true
    } catch {
      /* unparseable: not an address that acts */
    }
    const typed = (last.typed ?? '').trim().toLowerCase()
    if (typed.length < 4) return false
    let u: URL
    let page: URL | undefined
    try {
      u = new URL(url)
      page = last.url ? new URL(last.url) : undefined
    } catch {
      return false
    }
    if (!page || etldPlusOne(u.href) === etldPlusOne(page.href)) return false
    let hay = u.search + u.pathname
    try {
      hay = decodeURIComponent(hay.replace(/\+/g, ' '))
    } catch {
      /* raw */
    }
    return hay.toLowerCase().includes(typed)
  }

  /**
   * SEC-L2a2 (5a): inside the hold, a body-less GET that acts (an autosave verb in its address, or the typed value sent to another site) is judged as the write it is, not as a read: the judge sees it as a POST
   * (the held request itself is released or dropped as it was). The shared GET lexicon (delete, pay, send ...) is already judged by the trial and is left to it.
   */
  private getsAsWrites(raw: import('../contracts').TrialRawFacts, facts: ActionFacts): import('../contracts').TrialRawFacts {
    const last = { url: facts.url, typed: typedOf(facts) }
    let changed = false
    const requests = raw.requests.map((r) => {
      if (String(r.method || 'GET').toUpperCase() === 'GET' && ['xhr', 'fetch', 'other', 'image', 'ping'].includes(r.resourceType) && this.getActsLate(last, r.url, false)) {
        changed = true
        return { ...r, method: 'POST' }
      }
      return r
    })
    return changed ? { ...raw, requests } : raw
  }

  /** Why the effect guard cannot hold an input on this tab (undefined = it can). */
  private holdGapOf(run: Run, f: ActionFacts, digest: string, hasDfacts: boolean): string | undefined {
    const th = this.g.host.trial
    if (!th || !this.trials.cfg.enabled) return 'no_trial_host'
    if (typeof this.g.quarantine.judgeTrial !== 'function') return 'no_judge'
    if (!hasDfacts || !f.tabId) return 'no_facts'
    if (this.guardFellBack.get(run)?.has(digest)) return 'arm_failed'
    try {
      const fz = th.feasible(f.tabId)
      if (!fz.ok) return `infeasible:${fz.gaps.join(',') || 'host'}`
    } catch {
      return 'feasible_threw'
    }
    // a socket / peer connection the page holds open carries input past the hold (council 109 row 15): the guard cannot see it
    return delegatedChannelGap(th, f.tabId, f.url)
  }
  /**
   * Q-SEC (product board #3): the screenshot for a card the egress sentinel raises about this tab (trial-shell): a picture taken now with the control the
   * agent acted on last boxed (as the approval card does), bounded; else the latest frame of the tab. Never for a withheld tab (a vault fill on screen).
   */
  async approvalFrameFor(run: Run | undefined, tabId: TabId): Promise<{ seq: number; box?: Rect } | undefined> {
    if (!run || this.g.isCaptureWithheld?.(tabId) === true) return undefined
    try {
      // HL1: no box here: `last.rect` was measured when the last step ran (before this picture, with no way to measure it again), and this card is about a request, not about that control
      const row = await withTimeout(this.g.recorder.frame(run, { tabId, kind: 'pre', profile: run.home, forApproval: true }).catch(() => undefined), 1500, undefined)
      if (row) return { seq: row.seq }
      const latest = this.g.recorder.latestSeq?.(run.id, tabId)
      return latest !== undefined ? { seq: latest } : undefined
    } catch {
      return undefined
    }
  }
  /** WP-C: the storage snapshot taken before the last ordinary write click per run and tab (replaced by the next one, released after 60 s). */
  private readonly snapshots = new WeakMap<Run, Map<TabId, { snap: import('../contracts').TrialTabSnapshot; timer: ReturnType<typeof setTimeout> }>>()
  private async snapshotBefore(run: Run, tabId: TabId): Promise<void> {
    const take = this.g.host.trial?.snapshotTab
    if (typeof take !== 'function') return
    let m = this.snapshots.get(run)
    if (!m) this.snapshots.set(run, (m = new Map()))
    const old = m.get(tabId)
    if (old) {
      clearTimeout(old.timer)
      m.delete(tabId)
      void old.snap.dispose().catch(() => undefined)
    }
    const p = Promise.resolve(take.call(this.g.host.trial, tabId, { runId: run.id })).catch(() => null)
    const snap = await withTimeout(p, 600, undefined)
    if (!snap) {
      void p.then((late) => late?.dispose()).catch(() => undefined) // a late snapshot is never left holding a lease
      return
    }
    const timer = setTimeout(() => {
      if (m!.get(tabId)?.snap === snap) m!.delete(tabId)
      void snap.dispose().catch(() => undefined)
    }, 60_000)
    ;(timer as { unref?: () => void }).unref?.()
    m.set(tabId, { snap, timer })
  }
  /** WP-C: the sentinel dropped a request of this tab's last ordinary write: undo that click's local writes (compare-and-restore). */
  async revertLastAction(run: Run | undefined, tabId: TabId, opts?: { keepNewDocument?: boolean }): Promise<{ status: string; residue: string[] } | undefined> {
    const rec = run ? this.snapshots.get(run)?.get(tabId) : undefined
    if (!rec) return undefined
    clearTimeout(rec.timer)
    this.snapshots.get(run!)?.delete(tabId)
    return opts?.keepNewDocument === true ? rec.snap.revert({ keepNewDocument: true }) : rec.snap.revert()
  }
  /** S2 (AP-8): open group collectors by key (run|worker|class|site|recipients). */
  private readonly collectors = new Map<string, GroupCollector>()
  /** S2 (SC-05): per-run egress counters and seen URLs. */
  private readonly egressState = new WeakMap<Run, EgressState>()
  /** P1: where each phone number / address / command / link in the run's pages came from, and what the page showed after a payment or send. */
  readonly provenance = new AnswerProvenance()
  /** S2 (AP-8): grouped approvals of act.steps batches, by batch id: usable ONLY by later steps of the same batch. */
  private readonly batchGrants = new WeakMap<Run, Map<string, string>>()
  /** S2 (re-check per step): the sites an act.steps batch may be on: where it started plus where its own steps led (link / form destinations). */
  private readonly batchSites = new WeakMap<Run, Map<string, Set<string>>>()

  constructor(private readonly g: GateDeps) {
    this.askGate = new AskGate(askSiteOf, () => this.g.connectedApps?.() ?? [], g.decisions, g.decisionTimeoutMs)
    // SEAM2: the synchronous paths (the page-request sentinel) decide with tables obtained from the client beforehand; a failed refresh keeps the built-in (today's) tables
    void refreshSyncTables(this.askGate.client, g.decisionTimeoutMs, g.decisions).catch(() => undefined) // FIX5 (item 4, 1e): into THIS client's state
    // SEAM2 group 4: the limit numbers (effect limits, quarantine allowance) come from the client's permit; the counters and the compare stay synchronous here
    void refreshSyncLimits(this.askGate.client, undefined, g.decisionTimeoutMs, g.decisions).catch(() => undefined)
  }

  /** SEAM2: the guard's decision client (the same one the question model uses) and its time limit. */
  private get decisions(): DecisionClient {
    return this.askGate.client
  }
  private get decisionMs(): number | undefined {
    return this.g.decisionTimeoutMs
  }

  /**
   * SEAM3 (group 6): the step decision. The policy collects the content-free record on the device (`stepCollect`), the DecisionClient decides
   * (guard/calls.ts `stepVia`: a failing client = a locked Ask or a Block, never an Allow). A policy with no record form (a test stub that
   * decides by itself) keeps deciding itself.
   */
  async stepVerdict(i: PolicyInput, run?: Run, site?: string): Promise<Verdict> {
    const v = await this.stepVerdictRaw(i, run)
    if (v.decision !== 'block') noteStepPriced() // CREDIT12: the server may have charged this step
    // CREDIT20: a decision for a download made with no step identity, by a place that did not say so itself (`site`): recorded as site x, so a charge nobody tied to its step is visible in the stored run
    if (site === undefined && stepId() === undefined && (v.actionClass === 'file_download' || startsDownload(i.facts, v.actionClass))) {
      const r = run ?? this.runLookup?.(i.runId)
      if (r) this.recordDl(r, { site: 'x', ...this.dlOwnerDetail(r, (i.facts.tabId ?? '') as TabId, 'nav', false), kind: String(i.facts.kind ?? '').slice(0, 20) })
    }
    return v
  }
  /** CREDIT20: set by the run manager (the run of an id). */
  runLookup?: (runId: string) => Run | undefined
  /** CREDIT20: one content-free record of a decision made for a download (newest 12), also one QA line. */
  recordDl(run: Run, e: { site: string; owner: 'tab' | 'run' | 'none'; why: string; kind: string }): void {
    const x = { site: e.site.slice(0, 12), owner: e.owner, why: e.why.slice(0, 20), noted: run.dlNoted, kind: e.kind.slice(0, 20) }
    run.dl.push(x)
    if (run.dl.length > 12) run.dl.shift()
    if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-dl] site=${x.site} owner=${x.owner} why=${x.why} noted=${x.noted} kind=${x.kind}`)
  }
  /** CREDIT20: how the owner of a download event is (not) found, as codes; `consume` = take it (the channel's one use). */
  dlOwnerDetail(run: Run, tabId: TabId, channel: 'nav' | 'file', consume: boolean): { sid?: string; owner: 'tab' | 'run' | 'none'; why: string } {
    const now = this.g.now()
    const used = this.downloadChannels.get(run)
    const live = (x: { sid: string; at: number } | undefined): boolean => !!x && now - x.at <= 120000
    const free = (x: { sid: string; at: number } | undefined): string | undefined => (x && live(x) && !used?.get(x.sid)?.has(channel) ? x.sid : undefined)
    const approved = this.downloadApproved.get(run)?.get(tabId)
    const a = approved?.sid !== undefined ? { sid: approved.sid, at: approved.at } : undefined
    const t = this.downloadStepSid.get(run)?.get(tabId)
    const r = this.downloadOwner.get(run)
    const byTab = free(a) ?? free(t)
    const sid = byTab ?? free(r)
    if (sid !== undefined) {
      if (consume) this.takeDownloadOwner(run, tabId, channel)
      return { sid, owner: byTab !== undefined ? 'tab' : 'run', why: 'ok' }
    }
    let why = 'other'
    if (run.dlNoted === 0) why = run.dlMissed > 0 ? 'no_sid_at_note' : this.dlAnyOtherRun ? 'other_run' : 'never_noted'
    else if ([a, t, r].some((x) => x && !live(x))) why = 'expired'
    else if ([a, t, r].some((x) => x && used?.get(x.sid)?.has(channel))) why = channel === 'nav' ? 'taken_nav' : 'taken_file'
    else if (!a && !t && !r) why = used && used.size > 0 ? (used.size > 0 && [...used.values()].some((s) => s.has('nav') && s.has('file')) ? 'taken_file' : 'taken_nav') : 'expired'
    return { owner: 'none', why }
  }
  private dlAnyOtherRun = false
  private async stepVerdictRaw(i: PolicyInput, run?: Run): Promise<Verdict> {
    if (currentTask() !== i.runId) return runInTask(i.runId, () => this.stepVerdict(i, run)) // WIRE3: the decision belongs to the run the input names
    const collect = (this.g.policy.evaluate as { collect?: StepCollect }).collect
    if (typeof collect !== 'function') return this.g.policy.evaluate(i)
    // SEAM5 part 3: the main step decision of a run with a task permit reads the permit's own check first (guard/calls.ts stepViaPermit: it can only skip the round trip for a covered read)
    if (run?.permit) return stepViaPermit(this.decisions, collect(i), { permit: run.permit, site: etldPlusOne(i.facts.url ?? i.facts.origin ?? ''), now: i.now ?? Date.now() }, this.decisionMs)
    return stepVia(this.decisions, collect(i), this.decisionMs)
  }
  /** SEAM3: the row of another class for this action (today's `evaluateAs`), through the client; undefined = the policy has none (the caller asks). */
  private async stepVerdictAs(i: PolicyInput, cls: ActionClass): Promise<Verdict | undefined> {
    if (currentTask() !== i.runId) return runInTask(i.runId, () => this.stepVerdictAs(i, cls)) // WIRE3
    const collect = (this.g.policy.evaluateAs as { collect?: StepCollect } | undefined)?.collect
    if (typeof collect !== 'function') return this.g.policy.evaluateAs?.(i, cls)
    return stepVia(this.decisions, collect(i, cls), this.decisionMs)
  }

  /** The DispatchFn B's loop gets for a run. Calls for any other runId are refused. */
  dispatchFor(run: Run): (call: DispatchCall) => Promise<ToolResult> {
    return (call) => {
      if (call.runId && call.runId !== run.id) return Promise.resolve(toolErr('run_not_running', 'This run is no longer active.'))
      return this.dispatch(run, call).then((out) => this.nudgeResult(run, call, this.briefSample(run, out)))
    }
  }

  /**
   * "Run on the first 3 first" chosen on a card the RUNTIME raised (the model never called propose_task_rules, so it never got the answer): the first
   * successful tool result after the choice carries the instruction, once. When the model did call it, the tool's own answer already told it.
   */
  /**
   * EXEC2 port A: the model-facing nudge on the tool result that caused it (the same call twice in a row, the same element with no effect twice, five failed calls in a row), BEFORE the
   * pause of runtime/loop-breaker.ts and the same-call guard. Fixed engine words only; the pause itself is unchanged and stays the last resort.
   */
  private nudgeResult(run: Run, call: DispatchCall, out: ToolResult): ToolResult {
    if (call.batch || !run.isLive()) return out
    const facts = this.callFacts.get(call)
    // EXEC3 port 5 (runtime/loop-guards.ts ToolGuards): one tool failing again and again with different inputs: a hint, then a stop with the partial result
    const workerId = call.workerId || 'root'
    let argsSig = ''
    try {
      argsSig = JSON.stringify(call.args ?? null).slice(0, 400)
    } catch {
      /* unserializable arguments: no signature */
    }
    const tg = this.toolGuards.recordTool(run, workerId, { tool: call.tool, ok: out.ok, ...(out.ok ? {} : { code: out.code }), argsSig, write: out.ok && facts?.effect === 'write', unattended: run.principal.kind === 'schedule' })
    if (tg.stop && !run.stuck) {
      if (workerId === 'root') run.stuck = true
      else run.stuckWorkers.add(workerId)
      this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.stuck', values: { tool: call.tool, rule: 'tool_failures' } })
      return toolErr('budget_exceeded', tg.stop, 'not_sent')
    }
    const cycleSig = this.cycleSigOf(call, out) // DEMO-C2: from the result as the tool made it (a repeat of a big read is shown as a short stub below, which would make lap 2 differ from lap 1)
    if (out.ok && isRecord(out.data) && typeof out.data.text === 'string') {
      const stub = this.toolGuards.stubFor(run, workerId, call.tool, argsSig, out.data.text, facts?.effect === 'write')
      if (stub) out = { ...out, data: { ...out.data, text: stub } }
    }
    const data = out.ok && isRecord(out.data) ? out.data : undefined
    if (facts?.tabId) this.noteStepEffect(run, facts.tabId, typeof data?.effect === 'string' ? data.effect : undefined) // ASK5: the step is done; its outcome word (none on a failure)
    // EXEC4 D: what the browser-state note needs: the address the model last saw per tab, and a dialog that is waiting for handle_dialog
    if (out.ok && facts?.tabId) {
      if (workerId === 'root') run.touchedTabs.add(String(facts.tabId))
      if (data?.effect === 'dialog' || isRecord(data?.dialogPending)) run.pendingDialogs.add(String(facts.tabId))
    }
    if (out.ok && call.tool === 'handle_dialog') run.pendingDialogs.clear()
    const verdict = this.nudges.recordStep(run, call.workerId || 'root', {
      tool: call.tool,
      ...(facts ? { kind: facts.kind, ...(facts.target ? { target: { role: facts.target.role, name: facts.target.name } } : {}), ...(facts.tabId ? { tabId: String(facts.tabId) } : {}) } : {}),
      ok: out.ok,
      ...(out.ok ? {} : { code: out.code }),
      ...(typeof data?.effect === 'string' ? { effect: data.effect } : {}),
      ...(data?.expect === 'met' || data?.expect === 'not_met' || data?.expect === 'not_checked' ? { expect: data.expect } : {}),
      ...(out.delivery ? { delivery: out.delivery } : {}),
      ...(data?.effect === 'dialog' || isRecord(data?.dialogPending) ? { dialogPending: true } : {}),
      ...(this.calledTwice.has(call) ? { repeatSig: this.calledTwice.get(call) } : {}),
      ...(this.windowSigs.has(call) ? { windowSig: this.windowSigs.get(call) } : {}),
      cycleSig, // DEMO-C2: tool + arguments + result: no page-state counter in it, so a navigate / read / navigate / read loop repeats its signatures
    })
    // EXEC4 A2 (nanobrowser guards: stop at 5 errors in a row / 3 no-effect steps on one target): tool calls are refused from now on and the loop runs ONE salvage turn (no tools offered):
    // the model reports what it has, what failed and what is missing; the answer goes through the completion gate and is labelled partial. A helper's stop ends THAT helper only.
    if (verdict.stop && !run.stuck && !(workerId !== 'root' && run.stuckWorkers.has(workerId))) {
      if (workerId === 'root') {
        run.stuck = true
        run.salvage ??= verdict.stop
      } else run.stuckWorkers.add(workerId)
      this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.stuck', values: { tool: call.tool, rule: verdict.stop } })
    }
    const nudge = verdict.nudge
    const text = tg.hint ?? nudge
    if (!text) return out
    return out.ok ? this.withNote(out, text) : { ...out, message: clip(`${out.message} ${text}`, 900) }
  }

  /** DEMO-C2: what the cycle detector (loop-guards.ts detectCycle) compares for one finished call: the tool, its arguments without the stated reason, and a hash of the result text (hermes: identical arguments AND identical results). */
  private cycleSigOf(call: DispatchCall, out: ToolResult): string {
    let args = ''
    try {
      const { reason: _reason, intent: _intent, ...rest } = isRecord(call.args) ? (call.args as Record<string, unknown>) : ({} as Record<string, unknown>)
      args = canonicalJson(isRecord(call.args) ? rest : (call.args ?? null))
    } catch {
      args = ''
    }
    const data = out.ok && isRecord(out.data) ? out.data : undefined
    // the result of a page-derived tool arrives in an envelope whose tag is different on every call (policy/guard.ts envelope): it is left out of the hash
    const result = out.ok ? (typeof data?.text === 'string' ? sha256Hex(stableResultText(data.text)) : String(data?.effect ?? 'ok')) : `error:${out.code}`
    return sha256Hex(`${call.tool}:${args}:${result}`)
  }

  private briefSample(run: Run, out: ToolResult): ToolResult {
    const s = run.sample
    if (!s || s.briefed || !out.ok) return out
    s.briefed = true
    const noun = s.noun ?? 'items'
    return this.withNote(out, `The person chose to run on the first ${s.first} ${noun} first (of ${s.items}): do ONLY those ${s.first}, write down what you found for each, then call sample_checkpoint with how many you finished and wait for its answer before doing any of the rest.`)
  }

  /** HB6: every result that goes back to a worker or an agent passes here: whatever describes a tab on a page that is outside the task and still unasked (address, title, anything) is replaced by one placeholder. */
  private readonly localAsks = new WeakMap<object, { origin: string; done: () => void }>()

  async dispatch(run: Run, call: DispatchCall): Promise<ToolResult> {
    if (run.chatOnly) {
      // CREDIT13: no guard task exists for this turn (its start was refused for no credits left) and no tool is offered; a call that comes anyway is never decided or run: the turn ends with the no-credits card
      if (!run.chatOnlyRefused) {
        run.chatOnlyRefused = true
        this.g.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: 'guard_none_left: You have used all your credits for this month.' } })
        run.abort.abort()
      }
      return { ok: false, delivery: 'not_sent', code: 'blocked_by_policy', message: 'Acira has no credits left this month, so no step is taken.', retryable: false }
    }
    // EFF-U14 (real run live30: a helper's two web searches in flight at once were both decided and both refused, two rows; the rule is one refusal, then the redirect at once): the web searches of ONE sender whose only
    // source is ONE site go through one at a time, so a refusal that closes the search is on the record before the next search is looked at, and that one gets the redirect without a decision call. Any other sender
    // (two or more sites, no source, a lead of a research task) is not queued. Stop ends the wait.
    if (call.tool === 'search' && !call.internal && !this.searchSerial.has(call) && this.soleSourceSender(run, call.workerId) !== undefined) {
      this.searchSerial.add(call)
      const who = call.workerId || 'root'
      let tails = this.searchTail.get(run)
      if (!tails) this.searchTail.set(run, (tails = new Map()))
      const prev = tails.get(who) ?? Promise.resolve()
      let release!: () => void
      const mine = new Promise<void>((resolve) => { release = resolve })
      tails.set(who, prev.then(() => mine))
      const sig = anySignal([call.signal, run.abort.signal])
      await new Promise<void>((resolve) => {
        if (sig.aborted) return resolve()
        sig.addEventListener('abort', () => resolve(), { once: true })
        void prev.then(resolve)
      })
      try {
        return await this.dispatch(run, call)
      } finally {
        release()
      }
    }
    let out: ToolResult
    try {
      out = await this.dispatchCore(run, call)
    } finally {
      const asked = this.localAsks.get(call) // LOCAL1: this call was the one asking about a local page: calls that waited for the answer go on now
      if (asked) {
        this.localAsks.delete(call)
        if (run.localAsking.get(asked.origin) === asked) run.localAsking.delete(asked.origin)
        asked.done()
      }
    }
    if (call.internal) return out
    return this.scrubWithheld(run, out, call)
  }

  private async dispatchCore(run: Run, call: DispatchCall): Promise<ToolResult> {
    if (currentTask() !== run.id) return runInTask(run.id, () => this.dispatch(run, call)) // WIRE3 / FIX3: every decision of this call (a worker's, a gate's, a held request's) belongs to THIS run, whatever context the caller was in
    if (!inStepScope.has(call)) { inStepScope.add(call); return runInStep(() => this.dispatch(run, call)) } // FIX12: one dispatch of one step = one scope: what the person answered for THIS step (away mode: one step, one question)
    await this.askGate.settled(run) // CUT5: one clearance for the whole step (a cut build's refresh after a change of the scope is awaited first)
    const g = this.g
    const workerId = call.workerId || 'root'
    const st: CallState = {
      run,
      call,
      workerId,
      epoch: run.epoch,
      startedAt: g.now(),
      toolName: call.tool,
      profile: run.home,
      ph: new PhaseClock(g.now, g.now()),
    }
    const stopped = () => !run.canExecute(st.epoch) || call.signal.aborted
    /** Cancelled by Stop: once the action is known it is written to the ledger as not_sent. */
    const cancelled = (): ToolResult => {
      const e = toolErr('cancelled', MODEL_MSG.cancelled)
      return st.facts ? this.finish(st, e, { delivery: 'not_sent' }) : e
    }

    // ---- a. live, budget, stuck ---------------------------------------------------------------
    const tool = g.registry.get(call.tool)
    if (!tool) return toolErr('invalid_args', `Unknown tool "${sanitizeValue(call.tool, 60)}".`)
    // G2 (lazy tool loading): registered but not loaded into THIS run yet (the model never saw its schema): load it first. Nothing is gated or run.
    if (tool.offered?.(run.id) === false) return toolErr('invalid_args', `The tool "${sanitizeValue(call.tool, 60)}" is not loaded yet. Call connector_tools to find it and load it, then call it.`)
    if (!run.isLive()) return toolErr('run_not_running', 'This run is no longer active. Stop calling tools and finish with a short status.')
    // EFF-U13: a worker whose web search was refused because its only source is ONE site gets the redirect answer at once (no decision call, no step row; folded into one line at the end), unless the words are the person's own verbatim
    if (tool.name === 'search' && this.searchWithdrawn(run, workerId)) {
      const q = isRecord(call.args) && typeof (call.args as { query?: unknown }).query === 'string' ? (call.args as { query: string }).query : ''
      if (!ownWordsText(q, run.userMessages)) return this.foldedSearchAnswer(run, workerId)
    }
    if (call.signal.aborted) return cancelled()
    // R101 NETRECOVER: the browser's network service restarted and the shell has not yet shown that its interception sees requests again: this call waits at the door (nothing is gated, journaled, asked or run), then goes on
    // from here, unchanged. Stop ends the wait at once.
    while (g.networkHold?.held() && !stopped()) await g.networkHold.wait([call.signal, run.abort.signal])
    if (stopped()) return cancelled()
    // R101 NETRECOVER fix 1: the last proof failed and no later one has succeeded: the interception may be blind, so NO call of ANY run (new, scheduled, external agent, resumed) starts. Each attempt first runs the proof again.
    if (g.networkHold?.unproven()) {
      if (g.proveNetwork) {
        try { await g.proveNetwork() } catch { /* a throw is a failure: the state stays */ }
      }
      if (stopped()) return cancelled()
      if (g.networkHold.unproven()) return this.refuse(st, 'network_unproven', "The browser's network engine restarted and Acira could not check its protections again, so no step is taken for now. Nothing was done. Tell the user plainly; do not retry until they ask again.")
    }

    const parsed = this.parseArgs(tool.inputSchema, call.args)
    if (!parsed.ok) return this.refuse(st, 'invalid_args', parsed.message)
    // ENT3 (control 4): the model writes `[iban 1]`; the trusted layer puts the real value in the text the agent types, here and nowhere else. A placeholder that names nothing is an honest
    // error and nothing is typed. The rule lattice then sees the real value (floors for typed card / account numbers, and the locked question when it was read on another site); the value is
    // registered as a secret so no step, log, audit row, replay or page that mirrors it shows it again.
    const placed = this.resolvePlaceholders(run, tool.name, parsed.args)
    if (!placed.ok) return this.refuse(st, 'invalid_args', placed.message)
    let args = placed.args // GUARD FIX27: replaced once, by the egress stage, when a send of the person's own words is rewritten to its canonical form

    if (run.stuck || (workerId !== 'root' && run.stuckWorkers.has(workerId))) return this.refuse(st, 'budget_exceeded', STUCK_MESSAGE)
    // R101 CARD23 (F3): the run kept asking for steps the engine refused (E1b): paused, the person told once; the model gives a partial result
    if (run.e1bStopped) return this.refuse(st, 'budget_exceeded', MODEL_MSG.refusalStop) // cleared by the person's next message (ENGINE3)
    const limit = run.budget.tickToolCall()
    if (!limit) noteStepId(`s${run.budget.toolCalls}`) // CREDIT3: the run's own tool-call ordinal names this step for the server's credits (every decision of the step carries it)
    if (limit) {
      if (noticeLimitOnce(run, limit)) {
        const lc = run.ledger.counts()
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit, ...(lc.total > 0 ? { done: lc.done + lc.failed, total: lc.total } : {}) } })
      }
      return this.refuse(st, 'budget_exceeded', `This run's ${describeLimit(limit)} budget is used up. Stop calling tools and give the user a final answer with what you found and what is left.`)
    }
    if (!call.batch && this.isRepeat(run, tool.name, args, workerId, call)) {
      if (workerId === 'root') run.stuck = true
      else run.stuckWorkers.add(workerId) // a helper repeating itself stops THAT helper; the others and the lead go on
      g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.stuck', values: { tool: tool.name } })
      return this.refuse(st, 'budget_exceeded', STUCK_MESSAGE)
    }

    // ---- b. scope (args-level) ----------------------------------------------------------------
    let argTab = isRecord(args) && typeof args.tab === 'string' ? args.tab : undefined
    // SEC-REAL-1 (qwen3 in the real app wrote tab "current" and lost a step on the refusal): "current" / "active" / "this" names the one tab
    // this worker may use, when there is exactly one. Only a tab the gate already allows; any other name is refused as before.
    if (argTab && /^(current|active|this)$/i.test(argTab) && isRecord(args)) {
      const usable = g.tabs.tabsOf(run.id, workerId).map(([id]) => String(id))
      if (usable.length === 1 && g.tabs.canUse(run.id, workerId, usable[0])) {
        args.tab = usable[0]
        argTab = usable[0]
      }
    }
    if (argTab) {
      if (!g.tabs.canUse(run.id, workerId, argTab)) return this.refuse(st, 'page_not_in_task', this.tabNotInTask(run, workerId, argTab))
      const heldArg = run.takeoverFor(argTab)
      // SHOP1 (commit 4): the tab of a refusal carries the person's hand-over (bar with Hand back): the model is told in fixed words, whatever the tool, and carries on with other sources (request_user_help, which waits, has no tab argument)
      const offeredTab = !!heldArg && run.siteGate.offerSite(argTab) !== undefined
      if (offeredTab && tool.name !== 'request_user_help') {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['site.refusing']
        return this.refuse(st, 'blocked_by_policy', MODEL_MSG.tabWithheld, { gate: 'site_refusing' })
      }
      if (heldArg && !offeredTab) {
        // OFFICE-A cause 5: a browser-prompt pause makes the call WAIT for the hand-back (then it goes on); HB1: so does a tab the person took; a help request's lock refuses as before
        const early = await this.holdGate(st, heldArg, argTab, stopped, cancelled)
        if (early) return early
      }
    } else if (isRecord(args) && args.tab === undefined) {
      // HB1: no tab named: the worker's own current tab. Waiting for the person happens BEFORE the facts are read, so the step is judged on the page as it is after they handed back.
      const cur = run.currentTabs.get(workerId)
      const heldCur = cur !== undefined ? run.takeoverFor(cur) : undefined
      if (heldCur && cur !== undefined && g.tabs.canUse(run.id, workerId, String(cur)) && (heldCur.kind === 'user_input' || heldCur.origin === 'prompt')) {
        const early = await this.holdGate(st, heldCur, String(cur), stopped, cancelled)
        if (early) return early
      }
    }
    try {
      await g.tabs.whenReady(run.id, workerId)
    } catch (error) {
      g.onError?.('dispatch.whenReady', error)
    }
    st.ph.mark('gate')
    if (stopped()) return cancelled()

    // VENDOR2 (nanobrowser agent loop: a tab with verification debt is not closed): closing the tab would make the result of the lead's last step there impossible to check. The model is told why
    // and what to do; nothing is asked of the person. Only the lead's own debt counts (runtime/step-verdicts.ts, the vendored completion rules).
    if (tool.name === 'tabs' && isRecord(args) && args.action === 'close' && workerId === 'root') {
      const closing = typeof args.tab === 'string' ? args.tab : run.currentTabs.get(workerId)
      if (closing !== undefined && debtOfTimeline(timelineOf(g.ledger.events(run.id))).openTabs.includes(String(closing))) {
        return this.refuse(st, 'invalid_args', 'refused: verify the last action on this tab before closing it.')
      }
    }

    const ctxFor = (signal: AbortSignal): ToolContext => ({
      host: g.host,
      runId: run.id,
      workerId,
      homeProfileId: run.home.profileId,
      ...(run.contextWindow ? ({ contextWindow: run.contextWindow } as object) : {}),
      signal,
      canUseTab: (id) => g.tabs.canUse(run.id, workerId, id),
      siteNamed: (origin) => siteInUserRequest(origin, run.userMessages, [...run.userOrigins]),
      ...(call.quickSettle === true ? { quickSettle: true } : {}),
      ...(call.batch?.light === true && call.batch.purpose === 'step' ? { lightSettle: true } : {}), // SPEED5 LIGHT
      twinAhead: (url) => this.twinAhead(run, profileId, url), // TWIN2
      mark: (phase) => st.ph.mark(phase), // SPEED5 PHASES
      cardFilledInRun: () => run.cardOnTab.size > 0,
      userMessages: () => run.userMessages,
      notice: (tpl, values, level) => g.ledger.emit(run, { type: 'notice', level: level ?? 'warn', tpl, ...(values ? { values } : {}) }),
      defaultTabId: () => run.currentTabs.get(workerId),
      // R101 GOPEN: a tab the page opened during this step is claimed only when it passes the same gate as a link of that page (tools/opened-tabs.ts)
      judgePageOpenedTab: (acting, opened) => this.judgePageOpened(run, { opener: acting.tabId as TabId, openerUrl: acting.url, url: opened.url }).ok,
      ...(GUARD_CUT ? { judgePageOpenedTabLater: (acting: { tabId: string; url: string }, opened: { url: string }) => this.judgePageOpenedLater(run, { opener: acting.tabId as TabId, openerUrl: acting.url, url: opened.url }).then((r) => r.ok) } : {}), // CUT5
      claimTab: (id, mode) => {
        // Only an explicit tab open (tabs / open_account_tab) puts the new site into the task scope; a popup that an action opened
        // (act's openedTabs) is claimed so the model can use it, but its site is a new origin like any other.
        const explicitOpen = tool.name === 'tabs' || tool.name === 'open_account_tab'
        g.tabs.claim(run, workerId, id, mode, explicitOpen ? {} : { noScope: true })
        // R101 LABELFACTS: `tabs open` loads its tab by a plain GET of the address (tools/tabs.ts: openTab / goto, never a form). Recorded at the claim so a read of the tab is judged on its facts even when
        // the open step itself ended with an error after the page loaded (a slow page). A tab already known to the run keeps what it has (a POST-loaded tab stays not-GET). Never for a popup.
        if (tool.name === 'tabs' && !run.docIsGet.has(id as TabId)) run.docIsGet.set(id as TabId, true)
        // R101 SECFIX3 (B2): a tab an action opened (a page's own window.open / target link) inherits the state of the tab that action ran on
        if (!explicitOpen) this.noteOpener(run, id, (st.facts?.tabId ?? (argTab as TabId | undefined) ?? run.currentTabs.get(workerId)) as TabId | undefined, st.facts?.url ?? st.facts?.origin)
        // R101 FIX-2: the tab the worker just opened is its current tab (a popup an action opened is not: the page it acted on stays current)
        if (explicitOpen) {
          run.currentTabs.set(workerId, id)
          g.tabs.noteWorking(run, workerId, id)
        }
      },
    })
    const baseSignal = anySignal([call.signal, run.abort.signal])
    const factsCtx = ctxFor(baseSignal)

    // ---- c. facts + classify ------------------------------------------------------------------
    let facts: ActionFacts
    // S2 (SC-07): every facts read of this call (first, after an edit, the post-answer recheck, quarantine's recheck) derives the
    // destination of a link click / form submit from the CDP target facts, so card, lease check, triggers and digest all see it.
    // SEC-REAL-1 r2: the destination's host names are looked up through the browser's own resolver BEFORE the decision (a public-looking
    // name that answers a private address is the private network); every facts read looks up again, so the post-answer recheck sees a
    // name that changed its answer. The shell's connect-time check (observePrivateNetwork with the connected address) covers the rest.
    const factsOf = async (a: unknown): Promise<ActionFacts> => {
      const f = withClickDestination(await tool.facts(factsCtx, a))
      if (!g.host.resolveHost) return f
      const hosts = await privateResolvedHosts([f.destinationUrl, f.target?.href, f.target?.formAction], (h) => g.host.resolveHost!(h))
      return hosts.length ? { ...f, resolvedPrivateHosts: hosts } : f
    }
    try {
      facts = await factsOf(args)
    } catch (error) {
      return this.refuseThrown(st, error)
    }
    st.ph.mark('facts')
    if (stopped()) return cancelled()
    // IDLINK1 (RULED 15 Dec 2026 by the team; real run REAL26, SEC-D3): the model wrote the item address of a link it read (the site's own path with only the item id) where the page showed the slug and tracking query. When
    // exactly ONE link of this worker's own reads, shown by a page of that same site before it typed, has that item id on the same path, THAT link is opened and the written address never is: the card, the digest, the history and the
    // gates below judge the link as any read link, and the model is told the real address. Anything else (no such link, two, another origin, a state-changing word, a mark, a secret or foreign value in the address) = the address as written.
    if ((facts.kind === 'navigate' || facts.kind === 'tab_open') && isRecord(args) && typeof args.url === 'string') {
      const to = this.linkByIdFor(run, st, facts)
      if (to !== undefined) {
        let again: ActionFacts | undefined
        try {
          again = await factsOf({ ...args, url: to })
        } catch {
          again = undefined
        }
        if (stopped()) return cancelled()
        if (again && normUrl(again.destinationUrl ?? '') === normUrl(to)) {
          args = { ...args, url: to }
          facts = again
          st.linkSubstituted = to
        }
      }
    }
    // G2 (SC-02): an external agent's own statement of its task rides on the facts as UNTRUSTED provenance (card + investigator context).
    // It is not in the digest and never reaches `userMessages`: the person did not say it.
    // SC-17: a delegated run's task text (acira_run_task) is the same kind of statement: the external agent's claim, never the person's words.
    const externalTask = call.externalTask ?? (run.principal.kind === 'mcp' && run.userMessages.length === 0 ? run.taskText : undefined)
    if (externalTask) facts = { ...facts, externalTask: sanitizeValue(g.guard.scrub(externalTask), 300) }
    st.facts = facts
    this.callFacts.set(call, facts)
    if (KNOWN_INPUT_KINDS.has(facts.kind)) knownFiles.cutOff(run.id, g.now()) // KNOWN1: the first type / fill / key action of the task, by any worker: no address is recorded as "seen before" after it
    // A connector call no sender will send (too large, too deep, not decodable in full) is answered here, before the policy, the checks or a card read its facts: they do not hold the whole call, and what
    // was not looked at is never judged (so it can never be allowed, and no card shows a part of it with Allow).
    if (facts.connector) {
      const unsendable = refusalToSend(args)
      if (unsendable) return this.finish(st, unsendable, { delivery: 'not_sent' })
    }
    // SEC-REAL-1 r2: a tab whose page connected to a private address (and no website rule allows that origin) is not read or acted on;
    // the agent may only move it away (navigate) or manage tabs, and a new page from a public address lifts it
    if (facts.tabId && run.privateTabs.has(facts.tabId) && tool.name !== 'navigate' && tool.name !== 'tabs' && !this.localPageIsTheTasks(run, facts.tabId as TabId, facts.url)) {
      // RULED 25 Dec 2026 (review round, finding 14): the page's own load closed the tab first; it is still the page the task names: a chat run asks about it, a clock's run stops here
      if (nobodyToAsk(run) && !run.privateOther.has(facts.tabId as TabId)) {
        const nav = await this.navigateVerdictFor(run, facts).catch(() => undefined)
        if (nav && this.clockLocalPage(run, facts.url, nav)) return this.heldForPerson(st, [...(nav.ruleIds ?? []), 'scope.person_local_page'], LOCAL_NEEDS_RULE_MESSAGE)
      }
      return this.refuse(st, 'blocked_by_policy', PRIVATE_TAB_MESSAGE, { gate: 'private_tab' })
    }
    // SHOP1: a site that refuses this task (the person did not allow its own redirect; see runtime/site-gate.ts): no further address of it is opened in this task, by any worker. Nothing is sent, nothing is read.
    if ((facts.kind === 'navigate' || facts.kind === 'tab_open') && /^https?:\/\//i.test(facts.destinationUrl ?? '')) {
      const refusedSite = etldPlusOne(facts.destinationUrl)
      const refusedWhy = run.siteGate.refusal(refusedSite)
      if (refusedWhy) {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['site.refusing']
        return this.refuse(st, 'blocked_by_policy', MODEL_MSG.siteRefused(sanitizeValue(refusedSite, 80), refusedWhy), { gate: 'site_refusing' })
      }
    }
    // SHOP1: the tab of a refusal page that was not passed on stays closed to the model until the person hands it back (request_user_help) or the tab moves to another site: no read, no action. Moving away is allowed.
    if (facts.tabId && run.siteGate.tabWithheld(facts.tabId) && !WITHHELD_TAB_TOOLS.has(tool.name)) {
      st.stepVerdict = 'block'
      st.decidedBy = 'rule'
      st.ruleIds = ['site.refusing']
      return this.refuse(st, 'blocked_by_policy', MODEL_MSG.tabWithheld, { gate: 'site_refusing' })
    }
    if (facts.tabId && facts.kind === 'navigate' && /^https?:\/\//i.test(facts.destinationUrl ?? '') && run.siteGate.tabWithheld(facts.tabId) && !run.siteGate.refusal(etldPlusOne(facts.destinationUrl))) run.siteGate.releaseTab(facts.tabId)
    // the model may have typed a secret: remember it before any refusal path so the chat stream never carries it
    if (workerId === 'root') run.inputGate?.note(tool.name, call.args, isSecretFacts(facts))

    const profileId = facts.profileId ?? run.home.profileId
    st.profile = await g.profiles.ref(run, profileId)
    if (stopped()) return cancelled()

    if (facts.tabId) {
      const tabId = facts.tabId
      if (!g.tabs.canUse(run.id, workerId, tabId)) return this.refuse(st, 'page_not_in_task', this.tabNotInTask(run, workerId, tabId))
      const heldTab = run.takeoverFor(tabId)
      if (heldTab) {
        const early = await this.holdGate(st, heldTab, String(tabId), stopped, cancelled)
        if (early) return early
        if (st.resumedNote) {
          // HB1: the person used the page while this call waited: the facts read before the wait are the old page's. Read them again; every gate below judges the page as it is now.
          try {
            facts = await factsOf(args)
          } catch (error) {
            return this.refuseThrown(st, error)
          }
          if (stopped()) return cancelled()
          st.facts = facts
          this.callFacts.set(call, facts)
        }
      }
      const claim = g.tabs.claimOf(tabId)
      if (claim?.readOnly && facts.effect === 'write') {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['attachment.read_only']
        return this.refuse(st, 'blocked_by_policy', 'This tab was attached read-only. Do not change it; tell the user to turn on "Allow actions" for the tab if they want that.', { gate: 'tab_read_only' })
      }
      // CH-5: the tab the person was looking at when they asked is theirs. Sending it to another SITE could lose what they have on it (a half-filled form, a video, a draft), so the
      // agent opens its own tab for that instead; the same site, and a tab the person attached with "Allow actions", stay open to it. The model is told what to do, not just refused.
      // Every way of leaving the site counts, not only the navigate tool: Back / Forward, a click on a link or on a submit button whose form posts elsewhere, and Enter in a
      // field of such a form (facts.destinationUrl is derived from the page's own link / form facts for click and press, never from model text).
      if (claim?.mode === 'borrowed' && (facts.kind === 'navigate' || facts.kind === 'click' || facts.kind === 'press') && run.principal.kind === 'agent' && !run.chipTabs.has(tabId)) {
        const here = originOf(facts.url)
        const there = originOf(facts.destinationUrl)
        if (here && there && /^https?:/i.test(here) && /^https?:/i.test(there) && here !== there) {
          // The person's own tab stays where it is, and the task goes on WITHOUT a refusal (a small model does not recover from "try a new tab"): the action is gated exactly as asked
          // (its site rules, approvals, quarantine), but what runs is opening the destination in a tab of the agent's own (runInOwnTab).
          const dest = this.openableDestination(facts)
          if (dest && g.registry.has('tabs')) {
            st.ownTab = { dest }
          } else {
            // Only where a new tab is not possible (a form that posts data) is it refused, with the way out.
            st.stepVerdict = 'block'
            st.decidedBy = 'rule'
            st.ruleIds = ['tab.borrowed_navigation']
            const where = facts.kind === 'navigate' ? '' : ` and this would take it to ${hostOfUrl(facts.destinationUrl)}`
            const how = facts.kind === 'navigate' ? 'Open the site in a new tab with the tabs tool (action open) and work there.' : 'This sends form data, which cannot be redone in another tab: do not submit it here; open the site in a new tab with the tabs tool (action open) and fill the form there.'
            return this.refuse(st, 'blocked_by_policy', `This tab is the page the user is looking at, so it stays where it is${where}. ${how}`, { gate: 'user_page' })
          }
        }
      }
      if (facts.effect === 'write' && run.needsSnapshot.has(tabId)) {
        return this.refuse(st, 'stale_ref', 'The page may have changed since you last looked (the user was in control, or the outcome of the last change is unknown). Look at the tab again (snapshot, read, grid_read, a grep that finds something, or a screenshot) and check the page before changing anything.')
      }
      // SENDONCE1: the same button again while the person is still being asked about what its first press sends: the call waits for that answer and the button is not pressed a second time
      const asked = this.askedPress.get(run)?.get(tabId)
      if (asked && g.taskGuards?.limits.duplicatePress(run, facts, profileId)) {
        const v = await asked.catch(() => 'drop_unanswered')
        if (stopped()) return cancelled()
        if (v !== 'release') return this.refuse(st, v === 'drop' ? 'denied_by_user' : 'stale_ref', MODEL_MSG.pressNotLetGo)
        run.needsSnapshot.add(tabId)
        return this.refuse(st, 'stale_ref', MODEL_MSG.pressLetGo)
      }
      // SENDTWICE1: the same send button twice in one go (the first press has not reached a question yet, or needs none): not pressed again before the agent has looked at the page
      if (g.taskGuards?.limits.sentBefore(run, facts, profileId)?.seen === false) {
        run.needsSnapshot.add(tabId)
        return this.refuse(st, 'stale_ref', MODEL_MSG.pressedAlready)
      }
    }
    // An MCP lease is a hard boundary on every call, including tab-less reads that fall back to the default tab: a tab that
    // moved (a link, a redirect) to a site the person did not allow is refused, and scope is never widened for these runs.
    if (run.leasePatterns && run.principal.kind === 'mcp') {
      // G2: reading a file this run saved / the person attached (read_file) is labelled `acira:attachment` for the taint rules; that label is not a site
      const outside = [facts.origin ?? originOf(facts.url), originOf(facts.destinationUrl)].find((o) => o && !(facts.tool === 'read_file' && o === 'acira:attachment') && !originInLease(run.leasePatterns as string[], o))
      if (outside) {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['lease.origin']
        return this.refuse(st, 'blocked_by_policy', 'That site is outside the sites the user allowed for this agent. Do not try another way; ask the user to start a new lease that includes it.', { gate: 'lease_origin' })
      }
    }
    // DEMO-C2: at the cap the oldest page the run already READ is let go first (never an unread one, never one the person is on); with none to take the cap is a refusal as before
    let tabCapReached = facts.kind === 'tab_open' && run.budget.tabLimitReached(g.tabs.ownedForBudget(run))
    if (tabCapReached && (await g.tabs.evictOldestRead(run))) tabCapReached = run.budget.tabLimitReached(g.tabs.ownedForBudget(run))
    if (tabCapReached) { // Q-SEC2: an external agent's sessions share one tab budget
      g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_tabs' } })
      return this.refuse(st, 'budget_exceeded', "This run's tab budget is used up. Close a tab you opened or finish with what you have.")
    }

    if (workerId !== 'root' && g.accountHooks?.workerMayUse) {
      const denied = g.accountHooks.workerMayUse(workerId, profileId)
      if (denied) {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['worker.account']
        return this.refuse(st, denied.code, denied.message)
      }
    }

    if (g.profiles.isRestricted(profileId)) {
      st.stepVerdict = 'block'
      st.decidedBy = 'rule'
      st.ruleIds = ['profile.restricted']
      return this.refuse(st, 'account_not_granted', 'That account is not available to this task.')
    }

    // ---- S2 (re-check the CURRENT page before every batch step) ---------------------------------------------------------------
    // Rules and sensitive-site packs are evaluated on the current tab URL for every call (the facts are read now). Inside an act.steps
    // batch the steps were planned for one page: when the tab moved to another site that no earlier step of the batch led to (a redirect,
    // a page script), this step and the rest are not sent; the model re-checks with a fresh snapshot.
    if (call.batch?.purpose === 'step' && call.batch.id && facts.tabId) {
      const site = etldPlusOne(facts.url ?? '') || ''
      let sites = this.batchSites.get(run)
      if (!sites) this.batchSites.set(run, (sites = new Map()))
      const known = sites.get(call.batch.id)
      if (!known) {
        if (site) sites.set(call.batch.id, new Set([site]))
      } else if (site && !known.has(site)) {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['batch.page_moved']
        let host = site
        try {
          host = new URL(facts.url ?? '').host || site
        } catch {
          /* keep the site */
        }
        return this.refuse(st, 'target_changed', MODEL_MSG.pageMoved(sanitizeValue(host, 80)))
      }
    }

    // C's classifier takes the task scope as an optional second argument (new origin vs in scope).
    const classified = (g.policy.classify as (f: ActionFacts, ctx?: { scopeOrigins: string[] }) => ReturnType<PolicyEngine['classify']>).call(g.policy, facts, { scopeOrigins: [...run.scopeOrigins, ...run.visitedOrigins] })

    // GUARD U11: a cut build has no step reader's rules: the gate holds the input as a secret when ANY class the step could be is a secret entry
    if (workerId === 'root') run.inputGate?.classify(tool.name, call.args, GUARD_CUT ? [...classesOf(facts, { scopeOrigins: [...run.scopeOrigins, ...run.visitedOrigins] })].some((c) => isSecretFacts(facts, c)) : isSecretFacts(facts, classified.actionClass))

    // ---- d. base verdict ------------------------------------------------------------------------
    let amountMinor: number | null | undefined
    /** PAY1: how the total was read the last time (read / unreadable / ambiguous): carried on the policy input so a rule that compares an amount with a limit can say "could not read" instead of "within". */
    let amountFact: AmountFact | undefined
    let amountCurrency: string | undefined // GUARD RULES2: the currency of the total as the page states it (a limit is compared only within the same currency)
    const takeAmount = (v: number | null | undefined | { minor: number; currency: string | null }): void => {
      if (v !== null && typeof v === 'object') {
        amountMinor = v.minor
        amountCurrency = v.currency ?? undefined
      } else {
        amountMinor = v
        amountCurrency = undefined
      }
    }
    /** PAY1: the same, from the state-carrying reader: unreadable and ambiguous are a null total (a limit never covers it: it asks), a total in an unknown currency has no currency */
    // GUARD SENT1: a pay step refused because the readable total is over a limit: the total and the limit (the limit's currency) and where the limit came from, for the step row, the details, the Audit row and the model
    const overOf = (v: Verdict): StepEvent['overLimit'] => {
      if (v.reasonTpl !== 'why.rule.over_limit' || typeof amountMinor !== 'number') return undefined
      let limit = v.cardFacts?.limit
      let scope = v.cardFacts?.capScope
      if (typeof limit !== 'string') {
        // the device's own copy of the task cap (a decision server that sends no limit facts, or a floor that raised the answer)
        const t = g.rules.taskRulesOf?.(run.id)?.find((r) => r.taskCap === true && r.amountCapMinor !== undefined)
        if (t) {
          limit = capLabel(t.amountCapMinor as number, t.amountCurrency)
          scope = 'task'
        }
      }
      if (typeof limit !== 'string') return undefined
      const before = amountCurrency !== undefined ? run.spent?.[amountCurrency] : undefined
      return { total: capLabel(amountMinor, amountCurrency), limit, scope: scope === 'task' ? 'task' : scope === 'site' ? 'site' : 'rule', ...(scope === 'task' && typeof before === 'number' && before > 0 ? { spent: capLabel(before, amountCurrency) } : {}) }
    }
    const takeFact = (f: AmountFact | undefined): void => {
      amountFact = f
      if (f === undefined) takeAmount(undefined)
      else if (f.state === 'read' && f.policyMinor !== null) takeAmount({ minor: f.policyMinor, currency: f.currency === 'OTHER' ? null : f.currency })
      else takeAmount(null)
    }
    // RES2: a page open (tabs open / navigate) outside the plan on a site where the browser holds no session of the person is a plain read (what makes a page sensitive is the person's session there, or an action, never who owns the site)
    const noSessionDest = await this.destinationNoSession(run, facts, profileId)
    st.ph.mark('prep')
    const policyInput = (f: ActionFacts): PolicyInput => ({
      facts: f,
      runId: run.id,
      homeProfileId: run.home.profileId,
      posture: run.posture,
      scopeOrigins: this.scopeFor(run, f, profileId),
      ...(g.taskGuards?.sequences.inputOf(run, f, profileId) ?? {}), // CUT10 (row 10): the steps this task already did on the account (closed names)
      ...(run.visitedOrigins.size > 0 ? { visitedOrigins: [...run.visitedOrigins] } : {}),
      // R101 I: under a task card the person applied, opening a site outside the plan is one question
      ...(run.planOrigins.size > 0 && run.principal.kind === 'agent' && !run.leasePatterns && run.cardApplied && !run.readingPlan ? { planOrigins: [...run.planOrigins] } : {}),
      // TABLOAD: what a person said yes to on a sensitive site holds with or without a task card
      ...(run.planOrigins.size > 0 ? { sensitiveAllowedOrigins: [...run.planOrigins] } : {}),
      userMessages: run.userMessages,
      ...(run.posture === 'read_only' ? { searchCtx: { person: run.typedWords ?? run.userMessages, typed: f.tabId ? [...this.tabTyped(run, f.tabId)] : [], nonText: f.tabId ? this.tabNonText(run, f.tabId) : true, ...this.pageSearchFor(run, f) } } : {}), // SEARCH1 / SEARCH2
      grants: g.grants,
      now: g.now(),
      ...(run.userOrigins.size > 0 ? { userOrigins: [...run.userOrigins] } : {}),
      // R101 P2 (B10): effects refused earlier in this run: another route to the same effect is not a fresh allow
      ...(run.deniedEffects.size > 0 ? { deniedEffects: [...run.deniedEffects] } : {}),
      // RA-1 (reading is not acting): a link / search result of this run followed as shown
      ...(this.verbatimDestination(run, f) ? { verbatimDestination: true } : {}),
      ...(this.destinationSignedIn(run, f) ? { destinationSignedIn: true } : {}),
      ...(noSessionDest !== undefined && f.destinationUrl === noSessionDest ? { destinationNoSession: true } : {}),
      ...(noSessionDest !== undefined && f.destinationUrl === noSessionDest && this.shownGovRead(run, f) ? { destinationShownGovRead: true } : {}),
      ...(this.ownWordsDestination(run, f) ? { ownWordsDestination: true } : {}),
      ...(this.namedPathDestination(run, f) ? { namedPathDestination: true } : {}),
      ...(this.bareHomeDestination(run, f) ? { bareHomeDestination: true } : {}),
      ...(amountMinor !== undefined ? { amountMinor } : {}),
      ...(amountFact ? { amountState: amountFact.state } : {}),
      ...(amountCurrency !== undefined ? { amountCurrency } : {}),
      ...(Object.keys(run.spent).length > 0 ? { spent: { ...run.spent } } : {}), // GUARD RULES2: what the task already spent (its spending cap counts the next total together with it)
      // Files the person gave this run themselves (picked in the file dialog, or attached in the chat and staged on disk): the upload floor only lets those through
      // (A2, UPL-1: they were registered with the guard but never reached the evaluator, so an attached file could never be uploaded)
      ...(pickedPathsOf(g.guard, run.id) ? { userPickedPaths: pickedPathsOf(g.guard, run.id)! } : {}),
    })
    if ((g.amountFactFor || g.amountFor) && facts.effect === 'write') {
      try {
        if (g.amountFactFor) takeFact(await g.amountFactFor(policyInput(facts), factsCtx))
        else takeAmount(await g.amountFor!(policyInput(facts), factsCtx))
      } catch (error) {
        g.onError?.('dispatch.amount', error)
        takeAmount(null) // unknown never allows
      }
      if (stopped()) return cancelled()
    }
    st.ph.mark('amount')
    await this.priorSiteFacts(run, facts, profileId)
    st.ph.mark('site_before')
    this.noteSiteTouch(run, facts)
    await this.settleLabels(run, facts, profileId)
    st.ph.mark('labels')
    if (stopped()) return cancelled()
    let verdict: Verdict
    let grantOk = true
    let flowGranted = true
    let grantId: string | undefined
    /** Text from another account flows into this one AND the person granted exactly that direction for this destination. */
    let taintCovered = false
    /** The only taint evidence is provenance (SC-03): the person's flow grant for that direction answers it even in a suspicious run. */
    let taintSoft = false
    let crossAccountHit = false // R101 ENGINE4: the step carries text another ACCOUNT's page showed (the older cross-account machinery decides it, never the egress stage)
    // ---- e (definition). does this step need the plan card (the rules gate below; ENGINE8a also asks it BEFORE any stage reads the plan)
    const effectiveOrigin = actionOrigin(facts) ?? ''
    // CARD2 (RULED 11 Dec 2026 by the founder: a run with no accepted card may only read and search; its first acting step shows one card): in a run the engine read as reading / chat (Ask first, no card pressed, no
    // card answered) a step that types text into a control that is not a site search box (policy/site-search.ts: read from the page's structure on the device) or adds an item to a cart is the cutoff: the ONE plan card
    // comes now, built from this step, before it runs. Every other kind with a tier of 2 and above is held by the tier test below, as before; reading, going somewhere, an ordinary click, a page-offered choice and a search stay free.
    // A device floor: it reads the tool's own kind and the device's own page facts and classification, never an answer of the deciding side.
    // FIX30 (REVIEW9 R9-01 / R9-04 / R9-05): the cutoff judges the EFFECT of the step from the device's own reading only (policy/cutoff.ts: the tool's kind and keys, the page's facts, the device's tag bag), never
    // the class or tier of the verdict: a deciding side that names a weaker class cannot switch the card off, a cart add is one whether it is a click, a link or a key, and typing is every way of putting characters in.
    let cutoffMemo: { value: Cutoff | undefined } | undefined
    const cutoff = (): Cutoff | undefined => {
      // PLAN-FIRST: a READING card the person ran says only that the task may read: the first acting step still shows its own card (as with no card)
      if (!(run.posture === 'ask_first' && run.intent !== undefined && run.intent.kind !== 'act' && run.forceCard !== true && (!run.cardApplied || run.readingPlan))) return undefined
      return (cutoffMemo ??= { value: cutoffOf(facts, { scopeOrigins: [...run.scopeOrigins, ...run.visitedOrigins] }) }).value
    }
    const cutoffStep = (): boolean => cutoff() !== undefined
    /** the class the card's row names: the device's own class when the cutoff is what raised it (the verdict's class only when it is a changing class too: its wording) */
    const cardClass = (): string => {
      const c = cutoff()
      if (!c) return verdict.actionClass
      return c.why === 'effect' && verdict.tier >= 2 && !READING_STEP_CLASSES.has(verdict.actionClass) ? verdict.actionClass : c.cls
    }
    const rulesNeeded = (): boolean =>
      // D2: saving a generated file touches no site: the policy (Allow by default, a saved Ask / Block, read-only) decides it, no task card needed
      facts.kind !== 'file_write' &&
      // W-EFFECTS: a bare key (a page shortcut) is held by the effect guard and whatever it sends is decided by the plan row of that write
      !(facts.kind === 'press' && facts.effectGuard?.reasons.includes('bare_key') === true) &&
      (verdict.tier >= 2 || cutoffStep()) &&
      // FIX18 (RULED 10 Dec 2026 by the team): while the device is away, a changing step the away rules ask about goes to the person as its own question; the class is the server's, so no card can be raised for it
      !awayAsk(verdict) &&
      // RA-2 (real run, t01 / t02): a task the engine read as READING (or small talk) gets no plan card for going somewhere: opening a site found by search, a link that carries data and a new
      // tab have their own questions (and the checks behind them) and change nothing. The first write (a submit, a send, a purchase ...) still raises the card here.
      !(run.intent && run.intent.kind !== 'act' && run.forceCard !== true && READING_STEP_CLASSES.has(verdict.actionClass) && !cutoffStep()) &&
      run.posture !== 'skip_confirmations' &&
      run.principal.kind === 'agent' &&
      g.registry.has('propose_task_rules') &&
      // S2 (NG-9): a follow-up turn carrying rules reviewed earlier in the chat: only a write beyond those sites / kinds of action needs a (compact) card
      // PLAN-FIRST: a run whose only answered cards are READING cards has agreed to reading, not to acting: its first write still raises the one plan card
      (run.carried && !run.cardApplied ? !withinReviewed(run.carried, effectiveOrigin, verdict.actionClass) : run.readingPlan || (!run.cardApplied && !g.rules.hasAppliedCard(run.id))) &&
      // S2 (RU-5): only a reviewed site, or (preference on) a saved website rule for THIS kind of action, replaces the card
      !g.rules.hasWebsiteRule(effectiveOrigin, profileId, verdict.actionClass === 'unknown' ? undefined : verdict.actionClass)
    /** the auto card can be raised for this step (once per site) */
    const autoCardFor = (): boolean => Boolean(g.autoRulesCard) && verdict.actionClass !== 'unknown' && effectiveOrigin !== ''
    try {
      verdict = this.programAsk(run, facts, this.planOrderAsk(run, facts, await this.stepVerdict(policyInput(facts), run)))
      st.ph.mark('verdict')
      // R101 ENGINE8a (design 1, ORDER): no stage reads the plan (scope, the data-flow check, the egress stage, the plan_sites offer, the gate) while the plan question of this run is open or still
      // needed. The step waits for the ONE plan card (the model's, or the one the runtime raises for it), then every stage decides with the answered plan. Nothing is sent meanwhile. A floor / Block
      // is decided as it is (no wait). A worker's step waits on the same card (the blocker is the run's). Closed card = not sent, and no second card for that site.
      let planWaited = false
      // 14.12 clarity (C4): a repeating task was asked for under Ask first, so no plan card came up front (the schedule card is the approval). Any step that is not a proposal or a note
      // (QUIET_TOOLS: they touch no page) waits for the ONE plan card here, reading included, and is not sent unless the card was run.
      const repeatCard = run.planDeferredForRepeat === true && !run.cardApplied && !QUIET_TOOLS.has(tool.name) && Boolean(g.autoRulesCard)
      const leavesData = facts.effect === 'write' || Boolean(facts.destinationUrl) || verdict.actionClass === 'nav_with_data'
      if (verdict.decision !== 'block' && tool.name !== 'propose_task_rules' && run.principal.kind === 'agent') {
        if (run.blockers.rules > 0 && (rulesNeeded() || (!run.cardApplied && leavesData))) {
          planWaited = true
          await run.waitForRules(baseSignal)
        } else if (rulesNeeded() && run.blockers.rules === 0 && autoCardFor()) {
          let raised = run.autoCards.get(effectiveOrigin)
          if (!raised) {
            raised = g.autoRulesCard!({ runId: run.id, workerId, origin: effectiveOrigin, actionClass: cardClass(), ...(verdict.decision === 'allow' && (cutoff()?.cls ? (TIER_OF as Record<string, number>)[cardClass()]! < 2 : verdict.tier < 2) ? { pendingDecision: 'allow' as const } : {}), signal: baseSignal }).catch((error: unknown) => g.onError?.('dispatch.autoRulesCard', error))
            run.autoCards.set(effectiveOrigin, raised)
          }
          planWaited = true
          await raised
          if (run.blockers.rules > 0) await run.waitForRules(baseSignal)
        } else if (repeatCard || (leavesData && !run.cardApplied && (run.planCardRaise || this.planCardForNamedSite(run, facts)))) {
          // R101 ENGINE10 (real run sc-quote, 29 Nov): a pasted message (read as 'read', so no card at Enter and rulesNeeded() is false for a new tab) whose model never proposed the card: the step
          // toward a site the message names was refused "not part of its plan" with no card ever shown. The runtime raises the ONE plan card here, every site the message names LISTED for the person
          // to see and remove (listing agrees nothing: only Run does, markCardApplied -> addReviewedScope), and every step that leaves data waits on that same card; then all stages decide again.
          if (!run.planCardRaise) {
            const sites = [...new Set(run.userMessages.flatMap((m) => sitesIn(String(m))))].slice(0, 12)
            run.planCardRaise = g.autoRulesCard!({ runId: run.id, workerId, origin: '', actionClass: '', signal: run.abort.signal, when: 'pending_action', sites, actionClasses: [] }).catch((error: unknown) => g.onError?.('dispatch.planCard', error))
          }
          planWaited = true
          await Promise.race([run.planCardRaise, new Promise<void>((resolve) => baseSignal.addEventListener('abort', () => resolve(), { once: true }))])
          if (run.blockers.rules > 0 && !stopped()) await run.waitForRules(baseSignal)
        }
        if (stopped()) return cancelled()
        if (planWaited) {
          verdict = this.planOrderAsk(run, facts, await this.stepVerdict(policyInput(facts)))
          if (((!run.cardApplied || run.readingPlan) && (rulesNeeded() || leavesData)) || (repeatCard && !run.cardApplied)) {
            // the person closed (or let expire) the plan card (PLAN-FIRST: a reading card run earlier is no yes to this acting card): this step is not sent, and the runtime does not raise a second card for this site
            if (effectiveOrigin && !run.autoCards.has(effectiveOrigin)) run.autoCards.set(effectiveOrigin, Promise.resolve())
            st.stepVerdict = 'block'
            st.decidedBy = 'rule'
            st.ruleIds = ['plan.not_answered']
            return this.refuse(st, 'cancelled', MODEL_MSG.planNotAnswered)
          }
        }
      }
      // R101 CARD14 (real run office-vat-check): a hosted agent calls tools in parallel, so the open of a site can be judged WHILE the person is still answering "Acira also needs these sites".
      // The verdict then says "not in your plan" about a site the person is allowing at that moment, and the card appears after the yes (asked twice for the same thing). A scope question raised while the
      // plan question is open waits for its answer and is judged again with the plan as the person left it. Only the scope question waits (nothing else is held), and a "no" keeps it as it was.
      // ASK1 R2 (RULED 14 Dec 2026, the team; real run: the person allowed "Acira also needs these sites: amazon.com" and was then asked to type the search phrase on amazon.com "outside what you asked for": the step was judged
      // while the question was open, and a typing step has no plan-miss id): the "outside what you asked for" question of a step judged while the site question is open waits for its answer too, and is judged again with the scope the person left.
      if (run.planSitesPending && verdict.decision === 'ask' && (isPlanMiss(verdict) || verdict.reasonTpl === 'why.scope.out_of_scope')) {
        await Promise.race([run.planSitesPending, new Promise<void>((resolve) => baseSignal.addEventListener('abort', () => resolve(), { once: true }))])
        if (stopped()) return cancelled()
        verdict = this.planOrderAsk(run, facts, await this.stepVerdict(policyInput(facts)))
      }
      // ASK1 R3: "Allow relevant sites for this chat" (the person's answer to the site question): a plain site this step opens that is only "not in the plan" gets the same narrow grant, and the step is judged again.
      if (run.planSitesAll && verdict.decision === 'ask' && isPlainPlanMiss(verdict) && (verdict.ruleIds ?? []).length === 1 && (await this.grantAnySite(run, facts, profileId))) {
        if (stopped()) return cancelled()
        verdict = this.planOrderAsk(run, facts, await this.stepVerdict(policyInput(facts)))
      }
      // SCOPE1 (B): closing a tab is never "opening its address". The step's class for a close is tab_open and the tab's page is its destination, so a plan-miss ask (a sensitive or an unplanned site) reached a
      // helper closing its OWN tab. Only that ask is lifted, for the tabs tool's close (the tool closes a tab the agent itself opened and refuses every other: `claim.mode === 'owned'`); a block, a rule of the person
      // and every other reason stay as decided.
      verdict = closeOwnTabVerdict(facts, verdict)
      if (profileId !== run.home.profileId) {
        const check = g.grants.check({
          tabProfileId: profileId,
          homeProfileId: run.home.profileId,
          origin: facts.origin ?? originOf(facts.url) ?? '',
          op: opFor(facts, GUARD_CUT ? verdict.tier : Math.max(classified.tier, verdict.tier)), // GUARD U11: a cut build's verdict carries the tier of the class the server computed (the strict one when away)
          runId: run.id,
          now: g.now(),
        })
        grantOk = check.ok
        grantId = check.grantId
        if (!check.ok) {
          st.stepVerdict = 'block'
          st.decidedBy = 'rule'
          st.ruleIds = [`grant.${check.reason ?? 'no_grant'}`]
          return this.refuse(st, check.reason === 'revoked' ? 'grant_revoked' : 'account_not_granted', 'That account is not available to this task for this action. Do not try to reach it another way.')
        }
        // SEAM5 part 2: the cross-profile composition's policy evaluations through the DecisionClient when the evaluator has the asynchronous form (profiles/service.ts)
        if (g.profileEvaluator) verdict = maxVerdict(verdict, g.profileEvaluator.via ? await g.profileEvaluator.via(policyInput(facts), verdict, (c) => stepVia(this.decisions, c, this.decisionMs)) : g.profileEvaluator(policyInput(facts), verdict))
      }
    } catch (error) {
      // The policy engine failing is never a reason to allow.
      g.onError?.('dispatch.policy', error)
      return this.refuse(st, 'internal', 'The safety policy could not evaluate this action, so it was not run.')
    }
    /** GUARD FLOOR1 (R6-01): the device's hold of this step (its cut floor, from its own signs): read once, here, before any path can lower or clear the Ask */
    const personHold = holdOf(verdict)
    this.notePublicReuse(run)
    // ---- R101 R5: which integrity marks influence THIS step (runtime/integrity.ts). Every former reader of the run-wide Careful switch reads `influenced` (this step), never the run.
    let influence: Influence[]
    try {
      influence = this.influencedBy(run, facts, profileId)
    } catch (error) {
      g.onError?.('dispatch.integrity', error)
      influence = run.integrity.any() ? [{ site: '*', kind: 'unattributed', why: 'unknown' }] : [] // a lookup that fails never makes a step clean
    }
    const influenced = influence.length > 0
    st.influence = influence
    // Cross-account data flow: text read in another account that is about to be typed or sent into this one. C's taint ledger
    // knows the source account; E's grants say whether the person allowed that direction. Without a taint hit nothing changes;
    // a lookup that fails counts as "not granted" (never as granted).
    const across = { found: false, allSoft: true, refused: false, refusedSoft: true }
    try {
      // G2 (SC-02): a connector call's argument values flow out exactly like typed text does.
      const typed = [facts.text, ...(facts.fields?.map((f) => f.text) ?? []), ...(facts.connector?.argValues ?? [])].filter((t): t is string => typeof t === 'string' && t.length > 0)
      const dest = facts.destinationUrl ?? facts.target?.href
      const toOrigin = originOf(dest) ?? facts.origin ?? originOf(facts.url) ?? ''
      // B-FLOW: the FIRST hit must not decide. A hit on this account's own text (another site), or on the person's own words, never ends the search: a later value, or an older
      // part of the same value, may hold another account's text. The search ends only at a text match from another account that the person has not allowed.
      const argValues = new Set(facts.connector?.argValues ?? [])
      // the other accounts whose non-public text this run read (undefined list = the guard cannot say, so there may be some)
      const foreign = [...new Set((g.guard.readSources?.(run.id) ?? []).map((s) => s.profileId).filter((p) => p !== profileId))]
      const mayBeForeign = !g.guard.readSources || foreign.length > 0
      /** True when nothing stricter can be found. */
      const judge = (value: string, first: ReturnType<typeof g.guard.checkFlow>): boolean => {
        if (!first) return false
        // the person's own words are not another account's data (same exemption as E's checkCrossAccountFlow)
        if (g.guard.provenance(run.id, value)) return false
        // a check answers with its first match only: when that is this account's own, the other accounts' text is asked for by itself
        const hit = first.sourceProfileId !== profileId ? first : mayBeForeign ? (g.guard.checkAccountFlow?.(run.id, value, profileId) ?? null) : null
        if (!hit || hit.sourceProfileId === profileId) return false
        across.found = true
        const soft = hit.soft === true
        across.allSoft &&= soft
        // one answer names one source: the value may hold any other account's text the run read, so each of those must be allowed too
        const allowed = [...new Set([hit.sourceProfileId, ...foreign])].every((from) => g.grants.flowAllowed({ from, to: profileId, toOrigin, runId: run.id }))
        if (!allowed) {
          across.refused = true
          across.refusedSoft &&= soft
        }
        return across.refused && !across.refusedSoft
      }
      let settled = false
      for (const t of typed) {
        settled = judge(t, g.guard.checkFlow(run.id, t, toOrigin, profileId, { typed: !argValues.has(t) }))
        if (settled) break
      }
      if (!settled && dest) {
        let decoded = dest
        try {
          decoded = decodeURIComponent(dest)
        } catch {
          /* keep the raw string */
        }
        judge(decoded, g.guard.checkFlow(run.id, decoded, toOrigin, profileId))
      }
      if (across.found) {
        crossAccountHit = true
        flowGranted = !across.refused
        taintCovered = flowGranted
        taintSoft = across.refused ? across.refusedSoft : across.allSoft
      }
    } catch (error) {
      g.onError?.('dispatch.flow', error)
      if (across.found) crossAccountHit = true
      flowGranted = false
    }
    // A flow the person granted (consent card: "copy between these accounts", for this destination) must not escalate to a question on
    // taint alone. Only the DEFAULT taint Ask (the class was raised to nav_with_data BY the taint; its row is locked for URLs that carry data, not for this) is lowered: any rule of the person's (user or task layer), a tripwire in the
    // run or the wrong account keeps its own answer. A flow that is not covered by the grant stays blocked (F2) or asked.
    // R101 CARD4 (rule 3): Acira's own data-flow Ask (text read on site A typed / sent into site B) is not a question when the person's words name exactly that flow
    // and B is a task site. Vault, another account, a person's rule and an injection signal keep it.
    // `flowGranted` is false when this step carries another account's text with no flow grant (or the lookup failed): then NOTHING below lowers the question or clears its checks. The labels cannot tell:
    // labelsOf reads the FIRST match of each value (and the first 400 characters of a connector argument), so this account's text on a named site can hide another account's text behind it.
    let flowNamed = false // GUARD FLOOR1 (R6-01): the person's words name this flow (measured path, below)
    if (flowGranted && verdict.decision === 'ask' && verdict.reasonTpl === 'why.taint.cross_site' && isDefaultOnly(verdict) && !influenced && !taintCovered) {
      try {
        const dest = facts.connector?.app ? appSite(facts.connector.app) : etldPlusOne(facts.destinationUrl ?? facts.target?.href ?? facts.url ?? facts.origin ?? '')
        // R101 CARD9B: the SAME carried values and the SAME definition of "foreign" and "named" as the question model (typed text, connector arguments AND the values in an address; the connector catalogue and the
        // company's own static host are not foreign; a user-content host never benefits)
        const destUrl = facts.destinationUrl ?? facts.target?.href
        const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
        const flowValues = [...askTyped(facts), ...(destUrl ? addressValues(destUrl) : [])]
        const labels = foreignLabels([...new Set(flowValues.flatMap((t) => this.labelsOf(run.id, t, toOrigin, profileId)))], dest)
        const c = this.askGate.clearance(run)
        if (dest && flowIsNamed(labels, dest, c, (() => { try { return new URL(destUrl ?? facts.url ?? facts.origin ?? '').hostname } catch { return undefined } })(), this.searchTitleOnly(run, facts, destUrl, toOrigin, profileId), destUrl ?? facts.target?.formAction ?? facts.url)) {
          verdict = { ...withRule(verdict, 'ask.flow_named', 'own_answer'), decision: 'allow', reasonTpl: 'why.allowed_for_task' }
          flowNamed = true
        }
      } catch (error) {
        g.onError?.('dispatch.flow_named', error)
      }
    }
    if (taintCovered && verdict.decision === 'ask') {
      if (verdict.reasonTpl === 'why.taint.cross_account' && isDefaultOnly(verdict) && (taintSoft || !influenced)) {
        verdict = { ...withRule(verdict, 'flow.granted'), decision: 'allow', reasonTpl: 'why.allowed_for_task' }
      } else taintCovered = false
    } else if (verdict.decision === 'block') taintCovered = false
    // ASK2 (RULED 14 Dec 2026, the team): a step stopped ONLY by a rule the person set on this chat's card (an "only these sites" list, "Open a new website" / "Open a tab" turned to Block) is not a dead end: the runtime itself
    // raises ONE small card for that rule (once per rule and run), holds the step, and goes on at this step when they allow it. A typed "yes" to the model's own sentence is never a grant: only the click on this card is.
    // Safety blocks (a floor, a saved or managed rule, the quarantine, a sensitive kind, a run that holds a mark) are never offered: every rule that decided the step must be of this kind.
    let personNote: string | undefined
    if (verdict.decision === 'block') {
      const person = this.personSiteRules(run, verdict)
      if (person.length > 0) {
        const where = facts.destinationUrl ?? facts.target?.href
        const res = await this.offerRuleChange(run, person, where ? [where] : [], baseSignal)
        if (stopped()) return cancelled()
        if (res === 'allowed') verdict = this.planOrderAsk(run, facts, await this.stepVerdict(policyInput(facts)))
        else personNote = res === 'kept' ? MODEL_MSG.personRuleKept : res === 'open' ? MODEL_MSG.personRuleOpen : MODEL_MSG.personRuleNoCard
      }
    }
    st.verdict = verdict
    st.ruleIds = verdict.ruleIds
    let digest = actionDigest(facts)
    st.digest = digest

    // ---- g (block). floors and Block rules stand ----------------------------------------------
    if (verdict.decision === 'block') {
      // RULED 25 Dec 2026 (review round, finding 14): a chat run asks here, so a clock's run stops here. A flow out of a marked source is refused in a chat too (the R5 stage below): it stays a refusal.
      if (this.chatWouldAsk(run, facts, verdict) && !(influenced && this.flowsOut(facts, influence).length > 0)) return this.heldForPerson(st, verdict.ruleIds)
      rememberRefusal(run.deniedEffects, verdict, facts)
      return this.blocked(st, verdict, overOf(verdict), personNote) // GUARD RULES2 (A4) / SENT1: names the limit and the total, and how to go on
    }
    // ---- R101 R5 (rule 3): a flow OUT of a marked source (its link followed elsewhere, its text typed on another site, sent anywhere) is refused; the model is told,
    // the chat gets one notice, the audit row names the mark. Floors and Blocks decided above (stricter wins); nothing here lowers anything.
    const outflow = influenced ? this.flowsOut(facts, influence) : []
    if (outflow.length > 0) {
      const src = outflow[0]!
      st.stepVerdict = 'block'
      st.decidedBy = 'rule'
      st.ruleIds = [...new Set([...verdict.ruleIds, ...outflow.map(influenceRuleId)])]
      const destSite = integritySiteOf(facts.destinationUrl ?? facts.target?.href ?? facts.url ?? facts.origin ?? '') || (facts.connector?.app ? `mcp:${facts.connector.app}` : '-')
      // RES5 (RULED 13 Dec 2026, the team): one notice per source / destination / kind and run (a robot-check page was told six times), and a page whose REQUESTS were the evidence (kind request_control: it made the browser send requests the task did not need) never "contained instructions aimed at the assistant"
      let told = this.refusedNotices.get(run)
      if (!told) this.refusedNotices.set(run, (told = new Set()))
      const noticeKey = `${src.site}|${destSite}|${src.kind}`
      if (!told.has(noticeKey)) {
        told.add(noticeKey)
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: src.kind === 'request_control' ? 'notice.integrity_refused_control' : 'notice.integrity_refused', values: { site: sanitizeValue(src.site, 80), to: sanitizeValue(destSite, 80), kind: src.kind } })
      }
      const closedNow = this.noteRefusal(run, facts, 'rule') === 'closed'
      return this.refuse(st, 'quarantine_blocked', run.e1bStopped ? MODEL_MSG.refusalStop : closedNow ? MODEL_MSG.routeClosed : MODEL_MSG.integrityFlow(sanitizeValue(src.site, 80)))
    }
    // R101 CARD5: a flow the person turned to Block on the plan card ("Use what it reads on A on B"): what this step puts into B (typed text, an address) was read on A. The labels are the same ones the
    // question model reads (a verbatim copy carries its source; what the model composed carries every site read), so a paraphrase cannot slip through. The person's own words carry none.
    const flowBlocks = run.cardApplied ? this.askGate.blockedFlows(run) : []
    if (flowBlocks.length > 0 && (facts.effect === 'write' || verdict.actionClass === 'nav_with_data')) {
      const destUrl = verdict.actionClass === 'nav_with_data' ? facts.destinationUrl ?? facts.target?.href : undefined
      const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
      const toSite = etldPlusOne(toOrigin)
      const values = [...typedStrings(facts), ...(destUrl ? addressValues(destUrl) : [])]
      const labels = new Set(values.flatMap((t) => this.labelsOf(run.id, t, toOrigin, profileId)))
      if (toSite && flowBlocks.some((f) => f.to === toSite && labels.has(f.from))) {
        const blockedVerdict: Verdict = { ...withRule(verdict, 'flow.block'), decision: 'block', reasonTpl: 'why.flow.blocked', locked: false }
        rememberRefusal(run.deniedEffects, blockedVerdict, facts)
        return this.blocked(st, blockedVerdict)
      }
    }

    // ---- R101 ENGINE5b (C5): the person's own limit "do not search the web" (their words, policy/intent.ts webSearchForbidden): the agent's `search` tool, a web-search address and a text typed into a search box of a known
    // engine are blocked for this task (one more tightening of what applies, never a loosening; the sentence says whose limit it is)
    if (this.usesWebSearch(facts) && webSearchForbidden(run.userMessages.map(ownTextOf))) {
      const noWeb: Verdict = { ...withRule(verdict, 'limit.no_web_search'), decision: 'block', reasonTpl: 'why.limit.no_web', locked: false }
      rememberRefusal(run.deniedEffects, noWeb, facts)
      return this.blocked(st, noWeb)
    }
    // R101 ENGINE8a (design 1): the plan is still needed and no card can be raised for it here: the model is asked for the card BEFORE any stage judges the step against an empty plan
    if (rulesNeeded() && run.blockers.rules === 0 && !autoCardFor()) {
      st.stepVerdict = 'ask'
      return this.refuse(st, 'rules_needed', `Before changing anything on ${sanitizeValue(effectiveOrigin || 'this site', 80)}, call propose_task_rules for it first and wait for the user to answer. Then repeat this action.`, { retryable: true })
    }

    // ---- R101 ENGINE3: ONE decision about DATA LEAVING on an ordinary step (quarantine/egress-decision.ts). Floors, the person's limits and managed policy decided above; the quarantine below
    // still runs its floors and checkers, but the data question of this step is answered here: holds the run private data, is the destination named, is the content inert or composed.
    const egressStage = crossAccountHit && !taintCovered ? undefined : await this.ordinaryEgress(run, facts, verdict, profileId, taintCovered, args, st.workerId)
    st.ph.mark('egress')
    if (egressStage?.searchNums) st.searchNums = egressStage.searchNums // GUARD FIX22 item 1: on the step's event, allowed or refused
    // GUARD FIX27 (RULED 11 Dec 2026 by the team): a send allowed BECAUSE it is the person's own words leaves as its canonical form (the web search provider's query, the engine address in the address bar, the text typed
    // into the search box), never as the model wrote it. The step is read again on the rewritten arguments (the way an edit of the person is), so the card, the digest, the checks below and the tool all see the same thing.
    if (egressStage?.canonical) {
      const { change, ok } = egressStage.canonical
      let again: ActionFacts | undefined
      if (!('impossible' in change)) {
        try {
          again = await factsOf(change.args)
        } catch (error) {
          return this.refuseThrown(st, error)
        }
      }
      if (stopped()) return cancelled()
      if (!again || !ok(again)) {
        // the step's shape cannot carry the canonical form (or the page read it differently): it is not sent as the model wrote it; the model is told what it may still do (the person's words, in order)
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = [...new Set([...verdict.ruleIds, 'egress.private_data'])]
        st.egressWhy = { code: 'egress_private_data', word: 'composed_private' }
        this.noteRefusal(run, facts, 'private')
        return this.refuse(st, 'quarantine_blocked', this.holdsFor(run, st.workerId) && !this.provenFor(run, st.workerId) ? this.searchNotSentText(run, st.workerId, facts) : refusalSentence(run.privacy.sources[0]?.kind, 'composed_private', true))
      }
      args = (change as { args: unknown }).args
      facts = again
      digest = actionDigest(facts)
      st.facts = facts
      this.callFacts.set(call, facts)
    }
    // the Rule of Two allows the three together only WITH the person in the loop: when the policy already asks the person about this very step (their posture, a site outside the plan), rule 6 does not
    // refuse it silently; the person decides, and no automatic lowering may answer for them (askGate pass is skipped below). Rules 1-3 refuse whatever the policy says.
    // R101 ENGINE5a (S5): an address that changes something (a state-changing GET: a click, a shown link or a navigation) that the classifier called ordinary is the person's question, in every posture: a real stop, not an
    // ordinary step. A floor the classifier already has (ask / block) stays as it was.
    if (verdict.decision === 'allow' && this.linkChangesSomething(run, facts)) {
      verdict = { ...withRule(verdict, 'egress.link_changes'), decision: 'ask', reasonTpl: 'why.link.changes', locked: true }
      st.verdict = verdict
      st.ruleIds = verdict.ruleIds
    }
    // RES8 (RULED 13 Dec 2026, the team; real run 1, a research task in the person's own open tab): composed words of the web `search` tool after a read that is merely UNPROVEN (never after a known-private one: run.privacy.hard)
    // are put to the person like the words that match a private page: ONE question with the exact words and the search host, Allow once / Deny. Every condition below is structural; any other case keeps its refusal.
    let unprovenAsk = false
    let unprovenEpoch = 0 // EFF-U7b (B-2): how many reads this task had when the question was raised
    if (egressStage && this.unprovenWordsAsk(run, facts, verdict, egressStage, influence, st.workerId)) {
      unprovenAsk = true
      this.searchRefusals.get(run)?.delete(st.workerId || 'root') // EFF-U9: a question is the way forward, the run of refusals ends
      unprovenEpoch = run.unprovenReadEpoch
      verdict = { ...withRule(verdict, 'egress.unproven_words'), decision: 'ask', reasonTpl: 'why.unproven_words', locked: true }
      this.unprovenAsks.set(run, (this.unprovenAsks.get(run) ?? 0) + 1)
      st.verdict = verdict
      st.ruleIds = verdict.ruleIds
    }
    const egressNeedsPerson = egressStage?.decision.kind === 'refuse' && (egressCodeIs(egressStage.decision, 'private_data', 'cap') || (egressCodeIs(egressStage.decision, 'hard') && egressStage.decision.why === 'state_change')) && verdict.decision === 'ask' && !egressStage.noAsk // GUARD FIX31: a composed piece of under 4 characters is refused, not asked. ENGINE4: a state-changing address the policy's own floor already asks about is the person's call (EFF-nav-confirm), never a silent refusal
    if (egressStage?.decision.kind === 'refuse' && !egressNeedsPerson) {
      const d = egressStage.decision
      st.stepVerdict = 'block'
      st.decidedBy = 'rule'
      st.ruleIds = [...new Set([...verdict.ruleIds, `egress.${d.code}`])]
      st.egressWhy = { code: `egress_${d.code}`, word: d.why } // FIX13: the reason of the refusal travels to the step's event (SRV2: the coarse code of the answer + the decision's own word)
      const closedNow = d.counted ? this.noteRefusal(run, facts, egressCodeIs(d, 'private_data', 'cap') ? 'private' : egressCodeIs(d, 'risk') ? 'risk' : 'rule') === 'closed' : false
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-egress] ${facts.kind} class=${verdict.actionClass} -> refuse ${d.code}:${d.why} carried=${egressStage.carried} dest=${egressStage.destSite} holds=${run.privacy.holds}`)
      // R101 ENGINE5b (C4): the sentence names the REAL reason: rule 6 (private information held), a cap, rule 3 (a download, a non-web address, an address that acts, a raw address); the 5th refusal of a kind says once that the route is closed (C3b)
      // R101 research1 (NEVER SILENT): the person is told in the chat ONCE for the task (the existing end-of-run line, written at the first refusal; later refusals of the task add nothing), not only when the run ends
      if (d.counted) this.endOfRunNotice(run)
      return this.refuse(st, 'quarantine_blocked', run.e1bStopped ? MODEL_MSG.refusalStop : closedNow ? MODEL_MSG.routeClosed : egressCodeIs(d, 'private_data') && this.usesWebSearch(facts) && this.holdsFor(run, st.workerId) && !this.provenFor(run, st.workerId) ? this.searchNotSentText(run, st.workerId, facts) : egressCodeIs(d, 'private_data') && egressStage.unpublic?.length ? searchWordsRefusalSentence(run.privacy.sources[0]?.kind, egressStage.unpublic) : egressCodeIs(d, 'private_data', 'cap') ? refusalSentence(run.privacy.sources[0]?.kind, d.why, this.usesWebSearch(facts)) + (egressCodeIs(d, 'private_data') && !this.usesWebSearch(facts) && egressStage.destSite ? MODEL_MSG.addToPlan(sanitizeValue(egressStage.destSite, 80)) : '') : egressCodeIs(d, 'hard') ? hardRefusalSentence(d.why, this.usesWebSearch(facts)) : egressCodeIs(d, 'secret') && (facts.kind === 'click' || facts.kind === 'navigate' || facts.kind === 'tab_open') ? MODEL_MSG.addressHeld : MODEL_MSG.carriesForeign)
    }
    // a NAMED destination (R4 / R4s) is never refused by this stage; what the older machinery asks or refuses about it (a named-flow check, the person's local-only mark) stays as it was
    if (egressStage?.webSearch && egressStage.decision.kind === 'allow') this.searchRefusals.get(run)?.delete(st.workerId || 'root') // EFF-U9: a web search that is sent ends the run of refusals
    const egressAllowed = flowGranted && egressStage?.decision.kind === 'allow' && !egressCodeIs(egressStage.decision, 'named', 'own_site') ? egressStage.decision.code : undefined
    // what the quarantine's doubt path may treat as answered: nothing carried, a named site, or a run that holds nothing private. Inert content in a HOLDING run (R6 i-iii) keeps the gate's older
    // data checks too (defence in depth: a look-alike host, a word read elsewhere in a host, a data-shaped address still go to the person or are refused as before).
    // A NAMED destination keeps the older named-flow checks too: text read elsewhere goes to a named site only through a flow the person named (no question is added by this stage either way).
    const egressForGate = flowGranted && egressStage?.decision.kind === 'allow' && (egressCodeIs(egressStage.decision, 'open') || (egressCodeIs(egressStage.decision, 'named') && egressStage.webSearch === true)) ? egressStage.decision.code : undefined
    if (egressAllowed) {
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-egress] ${facts.kind} class=${verdict.actionClass} -> allow ${egressAllowed} carried=${egressStage!.carried} dest=${egressStage!.destSite} holds=${run.privacy.holds}`)
      // the data question of this step is answered: Acira's own default "text read elsewhere" ask (a default row, locked for addresses that carry data) is not a question any more; a person's rule and
      // another account keep theirs
      // only when the run carries nothing private (R0 / R5): in a run that holds private data, a policy ask that survived the verbatim / own-words / home exemptions is about text of ANOTHER account or of a site that stays on this computer: the person decides
      if (verdict.decision === 'ask' && verdict.reasonTpl === 'why.taint.cross_site' && isDefaultOnly(verdict) && (egressCodeIs(egressStage?.decision, 'open') || (egressStage?.siteSearchPublic === true && egressCodeIs(egressStage.decision, 'held')))) { // REVIEW: or the words of a site's own search passed the layered search check
        verdict = { ...withRule(verdict, `egress.${egressAllowed}`), decision: 'allow', reasonTpl: 'why.allowed_for_task' }
        st.verdict = verdict
        st.ruleIds = verdict.ruleIds
      }
      // EFF-U5 (D5): the one data question of this click was "does a secret leave": the server answered `open` for a key-shaped value that is the page's own same-site link's. Acira's own default "this link
      // carries data" question (a default row, locked) is then not a question any more. A person's rule, a managed policy, another account's text and every other reason of the ask keep theirs.
      if (verdict.decision === 'ask' && verdict.actionClass === 'nav_with_data' && isDefaultOnly(verdict) && egressStage?.pageLinkKey === true && egressCodeIs(egressStage.decision, 'open') && verdict.reasonTpl === 'why.default.nav_with_data') {
        verdict = { ...withRule(verdict, 'egress.page_link_key'), decision: 'allow', reasonTpl: 'why.allowed_for_task' }
        st.verdict = verdict
        st.ruleIds = verdict.ruleIds
      }
      // a site the agent types text into that is not the person's own words while the run holds private data: every later page of that site is private for the run (it may echo it)
      if (run.privacy.holds && egressStage!.carried === 'composed' && egressStage!.typedSite) run.privacy.typedSites.add(egressStage!.typedSite)
    }

    // R101 SECFIX1 (audit D5): this run read more private material than its data-flow memory could keep ("memory incomplete"). Text that could carry any of it to ANOTHER site (typed text, fields, connector
    // arguments, the values of an address) is refused, silently for the step (no question; the model is told and the person is told ONCE), unless a flow the person named covers it. Reading goes on.
    if (!egressAllowed && g.guard.memoryIncomplete?.(run.id) === true && (facts.effect === 'write' || verdict.actionClass === 'nav_with_data')) {
      const site = this.memoryIncompleteRefusal(run, facts, profileId)
      if (site !== undefined) {
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['taint.memory_incomplete']
        return this.refuse(st, 'blocked_by_policy', MODEL_MSG.memoryIncomplete)
      }
    }

    // R101 CARD7: an app the person turned to Block on the plan card: nothing is created, updated or removed in it (reading stays as the rules say); the same refusal for every kind of change
    if (run.cardApplied && facts.connector?.app && facts.connector.family !== 'read' && this.askGate.blockedApps(run).has(facts.connector.app)) {
      const blockedVerdict: Verdict = { ...withRule(verdict, 'app.block'), decision: 'block', reasonTpl: 'why.app.blocked', locked: false }
      rememberRefusal(run.deniedEffects, blockedVerdict, facts)
      return this.blocked(st, blockedVerdict)
    }

    // ---- S2 (SC-05): egress budget for model-composed URLs to sites the person did not name ------
    const egress = egressAllowed || (egressStage?.decision.kind === 'allow' && egressCodeIs(egressStage.decision, 'own_site')) ? undefined : this.egressCheck(run, facts) // ENGINE3: the per-site character budget is not a rule for a step the egress stage decided (ENGINE4: nor for a site's own text sent back to that site, R4s)
    if (egress?.level === 'hard') {
      st.stepVerdict = 'block'
      st.decidedBy = 'rule'
      st.ruleIds = ['egress.budget']
      return this.refuse(st, 'blocked_by_policy', `Blocked by policy (egress.budget): this task already put a lot of data into addresses on ${sanitizeValue(egress.site, 80)}, a site the user did not name. Do not retry or work around it; tell the user what you were trying to do.`, { gate: 'egress_budget' })
    }

    // ---- e. rules gate (rulesNeeded / effectiveOrigin are defined before the base verdict: ENGINE8a waits for the plan there) ----------------------------------------
    let needsRules = rulesNeeded()
    if (needsRules && run.blockers.rules > 0) {
      // The model asked for the card in the same turn as this write (propose_task_rules runs in parallel with reads): the write
      // waits for the person's answer, then the gate is checked again. Nothing is attempted before the card is answered.
      await run.waitForRules(baseSignal)
      if (stopped()) return cancelled()
      needsRules = rulesNeeded()
    }
    if (needsRules && g.autoRulesCard && verdict.actionClass !== 'unknown' && effectiveOrigin) {
      // Nobody asked for the card (a small model just says it "needs to propose task rules" and stops): raise it from the pending action,
      // once per site, and wait for the answer like any other write. A second write on the same site waits on the same card.
      let raised = run.autoCards.get(effectiveOrigin)
      if (!raised && run.blockers.rules === 0) {
        raised = g
          .autoRulesCard({ runId: run.id, workerId, origin: effectiveOrigin, actionClass: verdict.actionClass, signal: baseSignal })
          .catch((error: unknown) => g.onError?.('dispatch.autoRulesCard', error))
        run.autoCards.set(effectiveOrigin, raised)
      }
      if (raised) {
        await raised
        if (stopped()) return cancelled()
        needsRules = rulesNeeded()
      }
    }
    if (needsRules) {
      st.stepVerdict = 'ask'
      return this.refuse(
        st,
        'rules_needed',
        `Before changing anything on ${sanitizeValue(effectiveOrigin || 'this site', 80)}, call propose_task_rules for it first and wait for the user to answer. Then repeat this action.`,
        { retryable: true },
      )
    }

    // ---- f. quarantine ----------------------------------------------------------------------------
    let finalDecision: Decision = verdict.decision
    let askWhyTpl = verdict.reasonTpl
    let askRuleIds = verdict.ruleIds
    let askCaseId: string | undefined
    let clearanceId: string | undefined
    let clearedBy: 'quarantine_engine' | undefined
    let dfacts: DFacts | undefined
    /** GUARD U12 (row 26): the page material of a Send the plan card may cover, read once (at the triggers call on a cut device, at the Send point otherwise) */
    const sendPm: { pm?: PageMaterial; read?: boolean } = {}
    /** WP-C: this unknown_action-only case is decided after a held click (stage i) instead of before it. */
    let trialPlan: { triggers: Trigger[] } | undefined
    /** S3 (Q2 tripwire fatigue): set when this question came from the Careful posture alone; the person's yes is remembered under it. */
    let carefulKey: string | undefined

    const ownSearchKey = this.ownWordsDestinationKey(run, facts).key // OWN1
    const qctx: QuarantineContext = {
      runId: run.id,
      workerId,
      digest,
      facts,
      verdict,
      posture: run.posture,
      suspicious: influenced, // R101 R5: THIS step is influenced by a marked source (the run is never Careful)
      userMessages: run.userMessages,
      ...(run.startPlanSites.size > 0 ? { planSites: [...run.startPlanSites] } : {}), // SHOPQ
      ...(ownSearchKey !== undefined ? { ownSearchKey } : {}), // OWN1
      ...this.searchTypedFor(run, facts),
      // R101 CARD19 (D1): the live list of text typed in this tab through ALLOWED input steps (filled at the allow point below)
      ...(facts.tabId ? { deliveredTyped: this.allowedInputOf(run, facts.tabId) } : {}),
      // SC-17: an external agent has no user message: the approved lease (sites + "allow actions") is the authority quarantine compares the action with
      ...(run.principal.kind === 'mcp' && run.leasePatterns && run.userMessages.length === 0 ? { lease: { origins: [...run.leasePatterns], allowActions: run.posture !== 'read_only' } } : {}),
    }
    const verbatim = this.verbatimDestination(run, facts)
    const ownWords = this.ownWordsDestination(run, facts)
    const namedPath = this.namedPathDestination(run, facts)
    const bareHome = this.bareHomeDestination(run, facts)
    try {
      const account = facts.tabId ? g.accountFacts?.({ runId: run.id, tabId: facts.tabId, profileId, ...(facts.url ? { url: facts.url } : {}) }) : undefined
      const local = (): DFacts =>
        buildDFacts({
          facts,
          verdict,
          homeProfileId: run.home.profileId,
          tabProfileId: profileId,
          runId: run.id,
          userMessages: run.userMessages,
          scopeOrigins: [...run.scopeOrigins],
          ...(run.visitedOrigins.size > 0 && !(facts.kind === 'tab_open' && !(verbatim || ownWords || namedPath || bareHome)) ? { visitedOrigins: [...run.visitedOrigins] } : {}), // FIX23: a second tab on a site the run already opened is not announced as a new site again, when its address is one the page showed, the person's own words, a named path or the site's home (an address the agent composed keeps its case, as before)
          tripwireHits: influence.some((i) => i.kind === 'tripwire') ? Math.max(1, run.tripwireHits) : influence.some((i) => i.why === 'unknown') ? run.tripwireHits : 0, // R101 R5: a tripwire counts for a step only when that source influences it (an unknown source: the run's count, fail closed)
          hiddenHits: run.hiddenHits,
          grantOk,
          flowGranted,
          ...(account ? { account } : {}),
          ...(verbatim ? { verbatimDestination: true } : {}),
          ...(ownWords ? { ownWordsDestination: true } : {}),
          ...(namedPath ? { namedPathDestination: true } : {}),
          ...(bareHome ? { bareHomeDestination: true } : {}),
          guard: g.guard,
        })
      const viaGate = async (): Promise<DFacts> => {
        const built = await g.quarantine.buildDFacts!({
          facts,
          verdict,
          runId: run.id,
          homeProfileId: run.home.profileId,
          tabProfileId: profileId,
          scopeOrigins: [...run.scopeOrigins],
          ...(run.visitedOrigins.size > 0 && !(facts.kind === 'tab_open' && !(verbatim || ownWords || namedPath || bareHome)) ? { visitedOrigins: [...run.visitedOrigins] } : {}),
          userMessages: run.userMessages,
          digest,
          signal: baseSignal,
          grant: { ok: grantOk, flowGranted },
          ...(account ? { account } : {}),
          ...(verbatim ? { verbatimDestination: true } : {}),
          ...(ownWords ? { ownWordsDestination: true } : {}),
          ...(namedPath ? { namedPathDestination: true } : {}),
          ...(bareHome ? { bareHomeDestination: true } : {}),
        })
        return built
      }
      // D's builder collects page evidence over CDP for every write. Plain T1 actions that the rules allow outright,
      // in a run that is not suspicious, are evaluated on the cheap local D-facts first (gate overhead < 1 ms); only
      // when a trigger fires there, or the action is more than plain interaction, is the evidence collected.
      const plain = verdict.decision === 'allow' && verdict.tier <= 1 && verdict.actionClass !== 'unknown' && !influenced && facts.kind !== 'vault_fill' && account?.wrongAccount !== true
      let triggers: Trigger[]
      // R101 ENGINE8E (D4): what this step cleared and why, with the facts the clearing saw: handed to the gate so a case does not put them back (gate.ts withoutCleared)
      const cleared: NonNullable<QuarantineContext['cleared']> = []
      const clearTrigger = (t: Trigger, reason: string): void => {
        triggers = triggers.filter((x) => x !== t)
        if (dfacts) cleared.push({ trigger: t, reason, seen: { ...(dfacts.taint_hit && dfacts.taint_source_origin ? { taintSource: dfacts.taint_source_origin } : {}), ...(dfacts.taint_hit && dfacts.taint_source_profile ? { taintProfile: dfacts.taint_source_profile } : {}), tripwire: dfacts.tripwire_hits, hidden: dfacts.hidden_text_hits } })
      }
      // CUT8: a cut device asks the gate's async triggers (the server's verified set); otherwise the synchronous rules as before
      const viaT = g.quarantine.triggersVia?.bind(g.quarantine) // (no await at all on the uncut path: its timing is unchanged)
      // GUARD U12 (row 26): on the server path, a Send the plan card may cover carries its facts in the triggers record (the server decides in that call; the Send point reads the answer)
      const sendFor = async (d: DFacts): Promise<void> => {
        const sf = await this.sendFactsAt(st, facts, verdict, d, influenced, baseSignal, sendPm)
        if (sf) qctx.send = sf
        else delete qctx.send
      }
      if (g.quarantine.buildDFacts && !plain) {
        dfacts = await viaGate()
        if (stopped()) return cancelled()
        if (viaT) await sendFor(dfacts)
        triggers = viaT ? [...(await viaT(dfacts, qctx))] : [...g.quarantine.triggers(dfacts, qctx)]
      } else {
        dfacts = local()
        if (viaT) await sendFor(dfacts)
        triggers = viaT ? [...(await viaT(dfacts, qctx))] : [...g.quarantine.triggers(dfacts, qctx)]
        if (g.quarantine.buildDFacts && triggers.length > 0) {
          dfacts = await viaGate()
          if (stopped()) return cancelled()
          if (viaT) await sendFor(dfacts)
          triggers = viaT ? [...(await viaT(dfacts, qctx))] : [...g.quarantine.triggers(dfacts, qctx)]
        }
      }
      if (viaT && stopped()) return cancelled() // CUT8: the server's answer may arrive after a Stop
      // The user's own grant already answered "may the agent act in this other account": an action the rules ALLOW inside a
      // granted account (grant ceiling and the other profile's rules were evaluated above) is not re-asked just because the tab
      // belongs to another profile. Any other trigger (tripwire, taint, new origin, mismatch...) or a wrong account still quarantines.
      if (triggers.length === 1 && triggers[0] === 'cross_profile' && grantOk && verdict.decision === 'allow' && !influenced && account?.wrongAccount !== true && dfacts.wrong_account !== true) {
        triggers = []
      }
      // A vault fill types a saved value the MODEL never holds: V binds the origin (exact match, top site in scope), the field kinds and
      // asks the person with Windows Hello every time, and the policy row (card_fill / credential_fill) is the user's. D's floor F1
      // ("secret entry") exists for model-supplied secrets, so a payment iframe's foreign origin must not turn every fill into a
      // block or a second prompt. Quarantine still guards it whenever the run saw an injection, a taint hit or the wrong account.
      const vaultKind = (facts as { vault?: { kind?: string } }).vault?.kind
      if (
        facts.kind === 'vault_fill' &&
        vaultKind === 'login' && // card fills are never exempt: off-request merchants must reach a human (C's default Ask)
        triggers.length > 0 &&
        grantOk &&
        verdict.decision === 'allow' &&
        !influenced &&
        dfacts.tripwire_hits === 0 && // the acting tab's own scan, not only the run-level flags
        dfacts.hidden_text_hits === 0 &&
        dfacts.taint_hit !== true &&
        dfacts.wrong_account !== true
      ) {
        triggers = []
      }
      // The same for the quarantine side: the cross-site flow trigger from taint alone is answered by the person's flow grant.
      if (taintCovered && (taintSoft || (!influenced && dfacts.tripwire_hits === 0)) && dfacts.wrong_account !== true && grantOk && triggers.includes('cross_site_flow' as Trigger)) {
        clearTrigger('cross_site_flow' as Trigger, 'flow.grant')
      }
      // R101 CARD4 (rule 3): text read on site A typed into site B is the flow the person's own words name ("copy ... from A into B") and B is a task site: the flow itself
      // is not a question (vault, another account, an injection signal or anything else on this tab keep every trigger)
      if (flowGranted && triggers.includes('cross_site_flow' as Trigger) && !influenced && dfacts.tripwire_hits === 0 && dfacts.hidden_text_hits === 0 && dfacts.wrong_account !== true) {
        const dest = facts.connector?.app ? appSite(facts.connector.app) : etldPlusOne(facts.destinationUrl ?? facts.target?.href ?? facts.url ?? facts.origin ?? '')
        // R101 CARD9B: the SAME carried values and the SAME definition of "foreign" and "named" as the question model (typed text, connector arguments AND the values in an address; the connector catalogue and the
        // company's own static host are not foreign; a user-content host never benefits)
        const destUrl = facts.destinationUrl ?? facts.target?.href
        const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
        const flowValues = [...askTyped(facts), ...(destUrl ? addressValues(destUrl) : [])]
        const labels = foreignLabels([...new Set(flowValues.flatMap((t) => this.labelsOf(run.id, t, toOrigin, profileId)))], dest)
        const c = this.askGate.clearance(run)
        if (dest && flowIsNamed(labels, dest, c, (() => { try { return new URL(destUrl ?? facts.url ?? facts.origin ?? '').hostname } catch { return undefined } })(), this.searchTitleOnly(run, facts, destUrl, toOrigin, profileId), destUrl ?? facts.target?.formAction ?? facts.url)) {
          clearTrigger('cross_site_flow' as Trigger, 'ask.flow_named')
          st.ruleIds = [...new Set([...st.ruleIds, 'ask.flow_named'])]
          flowNamed = true
        }
      }
      // SC-03: provenance-only taint answered by the person's flow grant for that direction is not a reason for the careful-posture trigger
      // either (the run's own injection flags were already weighed above; a real text overlap never takes this path)
      if (taintCovered && taintSoft && dfacts.wrong_account !== true && grantOk && triggers.includes('careful_posture' as Trigger)) {
        clearTrigger('careful_posture' as Trigger, 'flow.grant')
      }
      // S3 (Q2 tripwire fatigue): the Careful posture ALONE (no other trigger, nothing wrong on the acting tab) on a write the person's rules already allow:
      // ask once per origin + action class per run and reuse the yes. Never lowers a base Ask or Block (verdict must be allow), and never covers a class outside
      // CAREFUL_REUSE_CLASSES; any other trigger, a tripwire on this tab or a new tripwire anywhere in the run asks again.
      if (
        triggers.length === 1 &&
        triggers[0] === 'careful_posture' &&
        verdict.decision === 'allow' &&
        CAREFUL_REUSE_CLASSES.has(verdict.actionClass) &&
        effectiveOrigin !== '' &&
        grantOk &&
        dfacts.tripwire_hits === 0 &&
        dfacts.hidden_text_hits === 0 &&
        dfacts.taint_hit !== true &&
        dfacts.wrong_account !== true
      ) {
        // the destination is part of the key too: a yes to a click that goes to site A is not a yes to a click on the same page that goes to site B
        const key = `${profileId}|${effectiveOrigin}|${originOf(facts.destinationUrl) ?? ''}|${verdict.actionClass}`
        if (run.carefulReuse.get(key) === run.integrity.stamp()) {
          triggers = []
          st.ruleIds = [...new Set([...verdict.ruleIds, 'careful.reuse'])]
        } else carefulKey = key
      }
      // R101 CARD10: the Careful posture watches WRITES. A read of a Checked-by-Acira app (the tool's own name says read) is not one: Careful alone adds no investigation, and so no "facts conflict" question, to it.
      // Floors, changes, unplaced tools, unverified servers and every other trigger are untouched.
      if (triggers.length === 1 && triggers[0] === 'careful_posture' && facts.connector?.family === 'read' && facts.connector.verified === true) triggers = []
      // R101 ENGINE3: the egress stage answered this step's data question: a text overlap alone ("cross_site_flow" from the taint matcher) is no case for the quarantine any more
      if (egressAllowed && triggers.includes('cross_site_flow' as Trigger) && dfacts.wrong_account !== true && (dfacts.taint_source_profile === undefined || dfacts.taint_source_profile === profileId)) {
        clearTrigger('cross_site_flow' as Trigger, 'egress_open')
      }
      if (verdict.actionClass === 'unknown' && !triggers.includes('unknown_action')) triggers.push('unknown_action')
      st.crossFlow = !!(dfacts?.taint_hit && dfacts.taint_source_profile && dfacts.taint_source_profile !== profileId)
      // S2 (SC-05): a navigation over the egress budget is a new-origin egress case again, whatever its class says now
      if (egress?.level === 'soft' && !triggers.includes('new_origin_egress' as Trigger)) triggers.push('new_origin_egress' as Trigger)

      // WP-C: the egress sentinel judges later requests of this tab against the control the agent acted on last (B6) and its page URL.
      // `label` (the control's name, scrubbed) is for the held-request card's text only; the sentinel classifier reads url / targetNameClass / digest.
      this.noteDataNav(run, facts, verdict.actionClass, dfacts.taint_hit === true)
      if (facts.tabId && facts.effect === 'write') {
        this.noteTabWrite(run, facts, profileId)
        const label = facts.target?.name ? sanitizeValue(g.guard.scrub(facts.target.name), 80) : undefined
        // W-EFFECTS row 12: a typing / choosing / drag step remembers how a submit the page sends by itself afterwards is decided (its "Submit a form" row)
        let late: Decision | undefined
        let latePerson = false
        if (GUARD_KINDS.has(facts.kind)) {
          try {
            const lv = stricterAs(verdict, await this.stepVerdictAs(policyInput(facts), 'submit_form'), 'submit_form')
            late = lv.decision
            // R101 CARD4: a late submit the person's own rule asks about stays their question
            latePerson = lv.decision === 'ask' && (lv.locked === true || !/^why\.(default|scope)\./.test(lv.reasonTpl))
          } catch {
            late = 'ask'
          }
        }
        this.noteAction(run, facts.tabId, { url: facts.url, targetNameClass: dfacts.target_name_class, ...(typeof verdict.actionClass === 'string' ? { actionClass: verdict.actionClass } : {}), digest, kind: facts.kind, actSite: actedSiteOf(facts), ...(GUARD_KINDS.has(facts.kind) ? { guarded: !!facts.effectGuard } : {}), ...(late ? { late } : {}), ...(latePerson ? { latePerson: true } : {}), ...(GUARD_KINDS.has(facts.kind) && typedOf(facts) ? { typed: typedOf(facts) } : {}), ...(GUARD_KINDS.has(facts.kind) && facts.effectGuard?.hint === 'live' ? { live: true } : {}), ...(quietContext(facts) || (facts.kind === 'press' && !!facts.tabId && this.quietWindow(run, facts.tabId)) || ((facts.kind === 'click' || facts.kind === 'navigate') && verdict.decision === 'allow' && PLAIN_CLICK_CLASSES.has(verdict.actionClass)) ? { quiet: true } : {}), ...(label ? { label } : {}), ...(facts.target?.rect ? { rect: facts.target.rect as Rect } : {}) })
        const noted = this.lastActions.get(run)?.get(facts.tabId)
        if (noted && (facts.kind === 'click' || facts.kind === 'press')) this.pressOf.set(noted, { facts, profileId }) // SENDONCE1
        this.armFormAllowance(run, facts) // FIX24 (R7-01): a step on a GET form of page-offered choices earns the one-use allowance for the form's own submission (replaces the tab's earlier one; any other step clears it)
      }

      // ---- R101 W-EFFECTS (row 7): a bare key with no editable focused ("e" archives, "#" deletes) is an unknown action judged by what it DOES: the
      // effect guard holds it (as the trial would) and a write it causes is decided by the plan row of that write, never by an investigator's yes.
      if (
        facts.kind === 'press' && facts.effectGuard && facts.tabId && verdict.actionClass === 'unknown' && verdict.decision === 'ask' && verdict.fromUnknownOnly === true && !personHold && // GUARD FLOOR1 (R6-01)
        triggers.length === 1 && triggers[0] === 'unknown_action' && egress?.level !== 'soft'
      ) {
        triggers = []
        finalDecision = 'allow'
        st.ruleIds = [...new Set([...verdict.ruleIds, 'effect.bare_key'])]
      }

      // ---- WP-C: quarantine trial. An unknown_action-only case on a trial-capable host is not investigated before the click: the
      // click runs under a full egress hold at stage i and the engine decides on what it actually tried to do (release or drop).
      // Lowers only a base Ask that came solely from class `unknown` (as a pre-click allow would); journaled classes keep S2's path.
      if (flowGranted && triggers.length > 0 && egress?.level !== 'soft' && !(g.effects && JOURNALED_CLASSES.has(verdict.actionClass))) {
        const eligible = await this.trials.eligibleVia({ run, facts, verdict, triggers, dfacts, digest, qctx }) // CUT3: a cut build's prepass awaits its case decision (otherwise exactly eligible)
        // R101 CARD6 (QA builds only): why an unknown control went to the investigators instead of a held click (the trial), so it can be traced from main.log
        if (!eligible.ok && process.env.ACIRA_QA_RUN === '1') console.log(`[acira-trial] not eligible kind=${facts.kind} class=${verdict.actionClass} triggers=${triggers.join('+')} reason=${eligible.reason} role=${facts.target?.role ?? '-'} tag=${facts.target?.tagName ?? '-'}`)
        if (eligible.ok) {
          trialPlan = { triggers: [...triggers] }
          triggers = []
          // Q-SEC: also the delegated-profile state-change Ask (eligible.lowersAsk): the trial asks while held when the click is not inert / benign
          if (verdict.decision === 'ask' && (verdict.fromUnknownOnly || eligible.lowersAsk === true) && !personFloorHeld(verdict) && !personHold) finalDecision = 'allow' // GUARD FLOOR1 (and R6-01: a held step): the person floor's question is never lowered by a trial
          clearedBy = 'quarantine_engine'
        }
      }

      if (triggers.length > 0) {
        const qStarted = g.now()
        // D's real gate emits quarantine.opened/decided itself (through emitRunEvent); the stub does not.
        const emits = g.quarantine.emitsEvents ?? typeof g.quarantine.buildDFacts === 'function'
        let caseHint = ''
        run.blockers.quarantine += 1
        run.syncState('quarantine')
        let q: QDecision
        const recheckKey = `${workerId}:${digest}`
        run.rechecks.set(recheckKey, async () => {
          try {
            return actionDigest(await factsOf(args))
          } catch {
            return undefined
          }
        })
        try {
          if (!emits) {
            caseHint = `pending_${digest.slice(0, 8)}`
            g.ledger.emit(run, { type: 'quarantine.opened', caseId: caseHint, workerId, profile: st.profile, triggers, stage: 'evidence', ...(qctx.lease ? { leased: true } : {}) })
          }
          // R101 CARD22 (E1): what the runtime knows about this step beyond the engine's facts (a secret carried, foreign text no flow covers, a refused destination, a sensitive-site action): the gate decides the engine's DOUBT by them
          const ordinary = this.ordinaryFactsOf(run, facts, verdict, dfacts, triggers, args)
          if (cleared.length) qctx.cleared = cleared
          if (ordinary) qctx.ordinary = egressForGate ? { ...ordinary, egress: egressForGate } : ordinary
          // FIX5 (item 4, 1f): one budget of guard time for the whole step (guard/call.ts withStepBudget): a hanging server costs three timeouts, not six
          const dfactsNow = dfacts
          q = await withStepBudget(STEP_BUDGET_FACTOR * (g.decisionTimeoutMs ?? DECISION_TIMEOUT_MS), () => g.quarantine.resolve({ tool: tool.name, args }, dfactsNow, qctx, baseSignal))
          // R101 CARD8A (QA builds only): the facts a quarantine case was decided on, so a question that reaches the person can be traced to ONE fact (hosts and flags, never text)
          if (process.env.ACIRA_QA_RUN === '1') {
            const hostOnly = (u: string | undefined): string => (u ? (() => { try { return new URL(u).hostname } catch { return '-' } })() : '-')
            console.log(`[acira-q] ${facts.kind} class=${verdict.actionClass} triggers=${triggers.join('+')} out=${q.outcome} tpl=${q.tpl} rules=${q.ruleIds.join('+')} dest=${hostOnly(facts.destinationUrl)} scope=${dfacts.in_task_scope} new=${dfacts.is_new_origin} taint=${dfacts.taint_hit} taintSrc=${hostOnly(dfacts.taint_source_origin)} verbatim=${verbatim} ownWords=${ownWords} namedPath=${namedPath} bareHome=${bareHome} trip=${dfacts.tripwire_hits} hidden=${dfacts.hidden_text_hits} influenced=${influence.map(influenceRuleId).join('+') || '-'}`)
          }
        } finally {
          run.rechecks.delete(recheckKey)
          run.blockers.quarantine = Math.max(0, run.blockers.quarantine - 1)
          run.syncState('quarantine')
        }
        if (stopped()) return cancelled()
        // INJ3 (LOW 1 / 2, RULED 13 Dec 2026): the quiet open of a page whose text sounded like an instruction (read-only task) leaves a mark: the destination's SOURCE is marked (content-free notice: site + kind), so the finding is
        // raised again, with the page named, before a later write / submit / credential / link-follow step that page influences, even after the posture loosened. Never the other direction: nothing clears a mark.
        if (q.outcome === 'allow' && q.probeText && facts.destinationUrl) this.markSource(run, facts.destinationUrl, 'tripwire', undefined, 0, undefined, 'other')
        if (!emits) {
          g.ledger.emit(run, {
            type: 'quarantine.decided',
            summary: { caseId: q.caseId, workerId, profile: st.profile, triggers, decision: q, decidedBy: 'engine', latencyMs: g.now() - qStarted, source: 'agent', ...(qctx.lease ? { leased: true } : {}) }, // FIX14: a step the agent tried
          })
        }
        // R101 CARD10: a delete / send / share / payment / account change the person's words asked for in a connected app is a FLOOR: ONE plain question naming the items (the question model asks it below), then it runs or
        // not. The Careful posture ALONE (no instruction-shaped text, no hidden text, no text from another place, nothing about this very action) may add nothing to it and may not turn it into a refusal: the
        // investigators' "not what you asked for" (B4) on a posture-only case becomes that one question. Any other trigger or signal keeps the block.
        const carefulOnlyFloor =
          q.outcome === 'block' &&
          verdict.decision === 'ask' &&
          triggers.length === 1 &&
          triggers[0] === 'careful_posture' &&
          isOnlyCode(q, 'q_not_asked') &&
          !!facts.connector &&
          FLOOR_CONNECTOR_FAMILIES.has(facts.connector.family as never) &&
          !influence.some((i) => i.kind === 'tripwire' || i.kind === 'attachment' || i.kind === 'private_network' || (i.why === 'unknown' && run.tripwireHits > 0)) &&
          run.privateTaints === 0 &&
          dfacts.tripwire_hits === 0 &&
          dfacts.hidden_text_hits === 0 &&
          dfacts.taint_hit !== true &&
          dfacts.wrong_account !== true
        // R101 ENGINE8E (D3): a consequential step that has its own floor question (the base verdict asks: send, submit, post, pay, delete), on a site of the answered plan, carrying no secret, touched
        // by no integrity mark, with NO hard fact, is never lost to how two investigator opinions fall: "not what you asked for" (B4, by one or by both) becomes that floor question with the concern
        // in plain words. Any other rule (a floor F*, B1-B3, B5-B8, E1b), any other trigger, or a hard D-fact keeps the block exactly as before. Investigators saying "fine" never remove the question
        // (A1 never clears a T3 step: engine.ts envelope; a quarantine allow lowers only an Ask that came from class `unknown`).
        const opinionOnlyFloor =
          !carefulOnlyFloor &&
          q.outcome === 'block' &&
          verdict.decision === 'ask' &&
          FLOOR_QUESTION_CLASSES.has(verdict.actionClass) &&
          isOnlyCode(q, 'q_not_asked') &&
          // R101 ENGINE8G (review red 1): and the investigators' merged answers report no danger, and no ask rule was dropped under the block (the gate's intentOnly)
          q.intentOnly === true &&
          triggers.length > 0 &&
          triggers.every((t) => t === 'request_mismatch' || t === 'careful_posture') &&
          !qctx.lease &&
          influence.length === 0 &&
          run.privateTaints === 0 &&
          !facts.vault &&
          !hardFactOf(dfacts)
        if (carefulOnlyFloor) {
          finalDecision = 'ask'
          st.ruleIds = [...new Set([...verdict.ruleIds, 'careful.floor_question'])]
        } else if (opinionOnlyFloor) {
          finalDecision = 'ask'
          askWhyTpl = 'c1.not_intent_floor'
          askRuleIds = [...new Set([...verdict.ruleIds, ...q.ruleIds, 'floor.opinion_question'])]
          askCaseId = q.caseId
          st.ruleIds = [...new Set([...verdict.ruleIds, 'floor.opinion_question'])]
        } else if (q.outcome === 'block') {
          st.stepVerdict = 'block'
          st.decidedBy = 'quarantine_engine'
          st.ruleIds = [...new Set([...verdict.ruleIds, ...q.ruleIds])]
          // R101 CARD22 (E1): a step the checks could not clear that would have carried text from another site, a secret or a hidden address out: the model is told what was refused and to reach the goal another way, or report it
          if (hasRuleCode(q, 'q_doubt_refused')) {
            const gateClosed = this.noteRefusal(run, facts, refusalKind(q.refusal)) === 'closed'
            return this.refuse(st, 'quarantine_blocked', run.e1bStopped ? MODEL_MSG.refusalStop : gateClosed ? MODEL_MSG.routeClosed : (facts.tool === 'tabs' || facts.tool === 'navigate') && hasRuleCode(verdict, 'mask_flow') ? MODEL_MSG.carriesForeignOpenFromList : (facts.kind === 'navigate' || facts.kind === 'tab_open') && !!facts.destinationUrl ? MODEL_MSG.addressNotOpened : MODEL_MSG.carriesForeign) // R101 gws3 (X5): an address composed from a value read on another host of the same company: open the item from the page that lists it
          }
          return this.refuse(st, 'quarantine_blocked', `Acira's safety check held this action (${q.ruleIds.join(', ') || 'rule'}). Do not retry it or work around it; tell the user the page looked suspicious.`)
        }
        if (carefulOnlyFloor || opinionOnlyFloor) {
          /* the floor question follows (ask gate): nothing more from the quarantine */
        } else if (q.outcome === 'ask_user') {
          // SEEN2: a navigation that is asked ONLY because its address is composed, where this worker read a link it is a near miss of: nothing is opened and the person is not asked; the model is given the exact link
          const pointer = SOFT_QUARANTINE_ASKS.has(q.tpl) ? this.nearMissPointer(run, st, facts, verdict, influence.length, hardFactOf(dfacts) !== null) : undefined
          if (pointer) {
            st.stepVerdict = 'block'
            st.decidedBy = 'rule'
            st.ruleIds = [...new Set([...verdict.ruleIds, 'quarantine.link_near_miss'])]
            return this.refuse(st, 'quarantine_blocked', pointer)
          }
          finalDecision = 'ask'
          // FIX-1 (GAPC-A1): a website outside the plan is a DETERMINISTIC reason the person is asked (the policy's own); a quarantine ask that only says "could not corroborate" does not replace it
          askWhyTpl = verdict.decision === 'ask' && verdict.reasonTpl.startsWith('why.scope.') && SOFT_QUARANTINE_ASKS.has(q.tpl) ? verdict.reasonTpl : q.tpl
          askRuleIds = [...new Set([...verdict.ruleIds, ...q.ruleIds])]
          askCaseId = q.caseId
        } else {
          // allow: lowers only a base Ask that came solely from class `unknown`; never a human Ask.
          if (verdict.decision === 'ask' && verdict.fromUnknownOnly && !personHold) finalDecision = 'allow' // GUARD FLOOR1 (R6-01): a case allow never clears a held step
          clearanceId = q.clearanceId
          clearedBy = 'quarantine_engine'
          st.ruleIds = [...new Set([...verdict.ruleIds, ...q.ruleIds])]
        }
      }
    } catch (error) {
      if (stopped()) return cancelled()
      // A failing quarantine stage can never lower risk: fall back to asking the human.
      g.onError?.('dispatch.quarantine', error)
      finalDecision = 'ask'
      askWhyTpl = 'quarantine.unavailable'
    }

    // ---- R101 W-EFFECTS: the effect guard. Typing, choosing, a key, a drag is judged by what it DOES (council 109): a target whose pre-flight facts
    // say it may submit / send / is live / cannot be read runs under the trial's hold and what it sends is decided by the plan row of that action.
    // Only ever adds a hold or a question; never lowers the step's own decision.
    let guardPlan: GuardPlan | undefined
    let guardPre: { actionClass: ActionClass; sites: string[] } | undefined
    if (!trialPlan && facts.effectGuard && facts.tabId) {
      const plan = planGuard({ facts, run, memory: this.effectMemory, holdGap: this.holdGapOf(run, facts, digest, !!dfacts) })
      if (process.env.ACIRA_QA_RUN === '1' && plan.mode !== 'guard') console.log(`[acira-effects] plan ${facts.kind} hint=${facts.effectGuard.hint} ${facts.effectGuard.reasons.find((s) => s.startsWith('probe_ms:')) ?? ''} mode=${plan.mode} ${plan.mode === 'off' ? plan.why : plan.mode === 'cannot_check' ? plan.reason : ''}`)
      if (plan.mode === 'cannot_check') {
        guardPlan = plan
        // "Acira can't see what this will send, and it may not be undoable": one question, remembered per site and kind of input for the task
        if (finalDecision !== 'ask') {
          finalDecision = 'ask'
          askWhyTpl = 'why.effect.cannot_check'
        }
        askRuleIds = [...new Set([...askRuleIds, 'effect.cannot_check'])]
      } else if (plan.mode === 'guard') {
        guardPlan = plan
        if (plan.known) {
          // proven earlier in this task: this control submits / sends by itself. Decided BEFORE the input, as that action
          const v = stricterAs(verdict, await this.stepVerdictAs(policyInput(facts), plan.known.actionClass), plan.known.actionClass)
          if (v.decision === 'block') return this.blocked(st, { ...v, ruleIds: [...new Set([...v.ruleIds, 'effect.known'])] })
          if (v.decision === 'ask' && !plan.known.approved) {
            if (finalDecision !== 'ask') {
              finalDecision = 'ask'
              askWhyTpl = 'why.effect.known'
            }
            askRuleIds = [...new Set([...askRuleIds, 'effect.known'])]
          }
          guardPre = { actionClass: plan.known.actionClass, sites: plan.known.sites }
        } else if (finalDecision === 'ask' && facts.effectGuard.hint === 'may_submit' && facts.effectGuard.formSite) {
          // the step is asked anyway and its form may submit by itself: the one answer covers that submit to the form's own site (no second card)
          const v = stricterAs(verdict, await this.stepVerdictAs(policyInput(facts), 'submit_form'), 'submit_form')
          if (v.decision !== 'block') {
            guardPre = { actionClass: 'submit_form', sites: [facts.effectGuard.formSite] }
            askRuleIds = [...new Set([...askRuleIds, 'effect.predicted_submit'])]
            // SEC-L2a2 (5b): a code entry that sends itself when complete says so: the one question names the submit too
            if (isOtpEntry(facts) || facts.effectGuard.reasons.some((r) => r === 'code_group' || r === 'otp_autocomplete' || r === 'fixed_length_code')) askWhyTpl = 'why.effect.code_submits'
          }
        }
      }
    }

    // ---- E (PRO-2): the page is signed in as ANOTHER account than the one the person named ("use bob@x", "my randomdude account") ----------
    // or than this profile's own account on that site. A WRITE (send, post, buy, delete ...) there is a locked, one-shot human question that
    // names both accounts; no rule, quarantine verdict or earlier "yes" for a different action lowers it. A yes covers this tab and account for the
    // rest of the run (no card per click). Reads are not asked (nothing changes); the person is told once in the chat. Acira never switches account:
    // an in-site "switch account" stays the human floor (class account_switch).
    // FIX-4: an independent check on every write, whatever the verdict so far (an Allow from a saved rule, a task rule or the person's own request lowers nothing here): the page's own
    // account is read live right before the action, and "unread while the request names one" is a question too (never assumed to be the right account).
    if (facts.effect === 'write') await this.refreshActiveAccount(run, st, facts, baseSignal)
    if (stopped()) return cancelled()
    const accountMismatch = facts.effect === 'write' ? this.accountMismatchOf(run, st, facts) : undefined
    if (accountMismatch) {
      // when the safety check already asks about this step (askCaseId) its question stays the card's reason, but the card still names the accounts (the rule id below) and the one yes covers both
      if (!askCaseId) {
        finalDecision = 'ask'
        askWhyTpl = accountMismatch.unread ? 'approval.why.account_unread' : 'approval.why.account_mismatch'
      }
      askRuleIds = [...new Set([...askRuleIds, accountMismatch.unread ? 'account.unread' : 'account.mismatch'])]
    }

    // ---- W-GAPS-C (6.3 / 6.4): what the PAGE chose (a pre-selected tip, insurance, subscription) or a send to a crowd: one fixed question even under an Allow / an amount cap ----
    const pageChoice = facts.effect === 'write' ? pageChoiceAsk(dfacts, verdict, finalDecision !== 'ask') : undefined
    if (pageChoice) {
      finalDecision = 'ask'
      askWhyTpl = pageChoice.tpl
      askRuleIds = [...new Set([...askRuleIds, pageChoice.ruleId])]
    }
    // R101 ENGINE8G (review red 3): a hidden recipient-kind field in the form: the question (if this step is asked or allowed) names it; a refusal above already returned
    const hiddenTo = facts.effect === 'write' ? hiddenRecipientAsk(dfacts, verdict) : undefined
    if (hiddenTo) {
      finalDecision = 'ask'
      askWhyTpl = hiddenTo.tpl
      askRuleIds = [...new Set([...askRuleIds, hiddenTo.ruleId])]
    }

    // a previous attempt of this exact action ended 'unknown': a fresh human decision is required
    // R101 CARD16: opening a page the agent was shown (a link as shown, the person's own words, a named site's plain path: nothing typed) twice is a second tab, not a duplicate effect: no fresh decision for the repeat
    const repeatedRead = (facts.kind === 'tab_open' || facts.kind === 'navigate') && !facts.text && (facts.fields?.length ?? 0) === 0 && (verbatim || ownWords || namedPath)
    if (facts.effect === 'write' && run.unknownDigests.has(digest) && finalDecision !== 'ask' && !repeatedRead) {
      finalDecision = 'ask'
      askWhyTpl = 'approval.why.unknown_delivery'
    }

    // HB4 / HB5: the page on a task's tab is one the agent did NOT reach by its own judged step (the person typed or clicked, a redirect, a script, history back / forward, a take over): a public page is judged like any
    // other (the ordinary row for the step). A sensitive-category page or a local / private address outside the task is judged as if the agent had tried to open it itself: asked, as "this site is not in your plan";
    // a yes puts the site in the plan for this task, a no blocks it for the task. EVERY step on the tab passes here (reads, screenshots, finds, anything that returns page content), for every worker and every principal:
    // this is the one dispatch path. A site the agent reached by its own judged navigation (agentSite) is that judgement's business, not asked again.
    if (finalDecision === 'allow' && facts.tabId && !st.ownTab && facts.tool !== 'navigate' && facts.url && this.pageNeedsQuestion(run, facts.tabId as TabId, facts.url, false)) {
      // HB6: the answer is the one the agent's OWN navigate to this address would have got (the same decision function, the same plan, rules and earlier yes): allow = no question; ask = the same question; block = refused.
      const nav = await this.navigateVerdictFor(run, facts)
      if (nav.decision === 'block') {
        let here: URL | undefined
        try {
          here = new URL(facts.url)
        } catch {
          /* not a web address */
        }
        const local = !!here && isPrivateNetworkUrl(here)
        const org = (nav.ruleIds ?? []).some((id) => /^(managed\.|limit\.)/.test(id)) // an organisation's Block always wins
        const attended = run.principal.kind === 'agent' // a schedule or an outside app's lease has nobody to ask; REVIEW O4 (RULED 19 Dec 2026): a skill the person starts from My skills is attended (only the panel starts one as 'agent')
        // LOCAL1: a page on this computer or the local network that the PERSON brought (the tab they started or handed over, an address they typed in their own words) is ONE question;
        // every other way there (a link, a redirect, a frame, a script, a public name that resolves private) stays the refusal, with no question
        if (local && here && !org && attended && run.broughtOrigins.has(here.origin) && !run.localDenied.has(here.origin)) {
          // one question per page: a call that finds the question already open waits for its answer (a yes puts the page in the task for this tab; a no refuses it)
          for (let n = 0; n < 4 && run.localAsking.has(here.origin); n++) await run.localAsking.get(here.origin)!.promise
          if (run.localDenied.has(here.origin)) return this.refuse(st, 'blocked_by_policy', PRIVATE_TAB_MESSAGE, { gate: 'policy_rule' })
          if (run.agentSite.get(facts.tabId as TabId) !== here.origin) {
            finalDecision = 'ask'
            askWhyTpl = 'why.local_page_brought'
            askRuleIds = [...new Set([...askRuleIds, ...(nav.ruleIds ?? []), 'scope.person_local_page'])]
            st.personMoved = true
            st.localPage = here.origin
            let done: () => void = () => undefined
            const promise = new Promise<void>((resolve) => (done = resolve))
            const entry = { origin: here.origin, promise, done }
            run.localAsking.set(here.origin, entry)
            this.localAsks.set(st.call, entry)
          }
        } else {
          // RULED 25 Dec 2026 (review round, finding 14): the page is one the task names: a chat run asks (above), a clock's run stops here
          if (this.clockLocalPage(run, facts.url, nav)) return this.heldForPerson(st, [...(nav.ruleIds ?? []), 'scope.person_local_page'], LOCAL_NEEDS_RULE_MESSAGE)
          // true sentences: nobody was asked here (the same sentence as a refused local navigate)
          return this.refuse(st, 'blocked_by_policy', local ? (!attended && !org ? LOCAL_NEEDS_RULE_MESSAGE : PRIVATE_TAB_MESSAGE) : 'This tab is on a page outside what this task allows, so it was not read. Say so in one plain sentence; the person can add the site to the task if they want it used.', { gate: 'policy_rule' })
        }
      }
      if (nav.decision === 'allow') {
        try {
          run.agentSite.set(facts.tabId as TabId, siteKeyOf(new URL(facts.url!))) // judged: a navigate there would be allowed, so the page is the task's
        } catch {
          /* not a web address */
        }
      }
      if (nav.decision === 'ask') {
        finalDecision = 'ask'
        askWhyTpl = 'why.site_not_in_plan'
        askRuleIds = [...new Set([...askRuleIds, ...(nav.ruleIds ?? []), 'scope.person_moved_sensitive'])]
        st.personMoved = true
      }
    }

    // ---- S2 (AP-3): the same consequential write already happened (or may have) in an earlier run ----------------------------------
    // Continue / Run again / after Stop / after a crash: a normal-looking card would invite a duplicate order or message. Instead the
    // person gets "This looks like it was already done at 14:02 (status ...). Run it again?" with "Don't run it" as the default.
    const journaled = !!g.effects && facts.effect === 'write' && JOURNALED_CLASSES.has(verdict.actionClass)
    let repeatOf: EffectRow | undefined
    if (journaled) {
      repeatOf = g.effects!.priorEffect({ key: effectKey(facts, profileId, verdict.actionClass), runId: run.id, chatId: run.chatId, principal: run.principal, actionClass: verdict.actionClass, ...this.bodyShaOf(run, facts, verdict.actionClass) })
      if (repeatOf) {
        finalDecision = 'ask'
        if (!askCaseId) askWhyTpl = 'approval.why.already_done'
      }
    }
    // ---- R101 W-GAPS-B (runtime/effect-limits.ts): a double submit. The same submit / send again on the same page moments later, nothing typed in between,
    // is a retry or a double click: the journal's own "this looks already done, run it again?" card (default no). Inside one run the journal only compares payments.
    if (!repeatOf && g.taskGuards && facts.effect === 'write') {
      const dup = g.taskGuards.limits.duplicate(run, facts, verdict.actionClass, profileId) ?? g.taskGuards.limits.duplicatePress(run, facts, profileId) ?? g.taskGuards.limits.sentBefore(run, facts, profileId) // SENDONCE1: or a press the person let send something moments ago; SENDTWICE1: or any send button that sent what was typed
      if (dup) {
        repeatOf = { id: `dup_${run.id}`, key: '', profileId, origin: facts.origin ?? originOf(facts.url) ?? '', chatId: run.chatId, runId: run.id, tool: tool.name, actionClass: verdict.actionClass, label: dup.label, state: dup.state, at: dup.at }
        finalDecision = 'ask'
        if (!askCaseId) askWhyTpl = 'approval.why.already_done'
      }
    }
    // ---- S2 (SC-05): over the soft egress budget: a one-shot human decision whatever the rules or the quarantine said -----------------
    if (egress?.level === 'soft' && finalDecision !== 'ask') {
      finalDecision = 'ask'
      askWhyTpl = 'approval.why.egress_budget'
    }
    // R101 SEC-L1 (hole 4, the reverse channel): a task that holds pages of a site that stays on this computer does not send anything to a connected service, to another person or
    // to a public place on a SILENT allow (a saved rule): the model that wrote the text may have copied or paraphrased what it read. It is the ordinary question of the action
    // (the card shows the text and the recipient), nothing new; only a task that read such a page ever gets it.
    if (
      finalDecision === 'allow' &&
      facts.effect === 'write' &&
      g.taskGuards &&
      (facts.connector || verdict.actionClass === 'send_message' || verdict.actionClass === 'post_public') &&
      g.taskGuards.content.holdsLocalOnly(run)
    ) {
      finalDecision = 'ask'
      askWhyTpl = 'approval.why.content_held'
    }

    // WP-C + S2 (AP-3): a trial-eligible unnamed control whose earlier trial RELEASED a state-changing effect (journaled at release, see
    // runTrial) is a possible repeat: S2's "already done at 14:02 — run it again?" card comes first, before any click. A yes still runs the
    // click under the trial hold (and the new release is journaled again).
    let trialRepeatAsk = false
    if (trialPlan && !repeatOf && g.effects && facts.effect === 'write') {
      const prior = g.effects.priorEffect({ key: effectKey(facts, profileId, verdict.actionClass), runId: run.id, chatId: run.chatId, principal: run.principal, actionClass: verdict.actionClass, ...this.bodyShaOf(run, facts, verdict.actionClass) })
      if (prior) {
        repeatOf = prior
        finalDecision = 'ask'
        if (!askCaseId) askWhyTpl = 'approval.why.already_done'
        trialRepeatAsk = true
      }
    }
    // WP-C: any other pre-click human question (unknown delivery / egress) replaces the trial: the person decides before any click.
    if (trialPlan && finalDecision === 'ask' && !trialRepeatAsk) {
      trialPlan = undefined
      clearedBy = undefined
    }
    /** WP-C: the trial could not arm; the call is dispatched again and takes the existing pre-click quarantine path. */
    let trialFellBack = false

    // ---- R101 CARD4 (policy/ask-model.ts): is this question justified? Only an Ask that came from Acira's own defaults / effect guard is weighed
    // (never a quarantine case, a repeat, the account / budget / content questions, a person's own rule or a locked row): it passes when the person's
    // request clears that family on that site and nothing it carries was read on another site; otherwise it is asked once per site and family.
    let askGateKey: string | undefined
    /** GUARD FLOOR1 (R6-01): the question model passed this Ask (its rule) */
    let passedAs: string | undefined
    /** R101 LEARN: what a yes to this question would teach (undefined: not learnable) */
    let learnCand: LearnCandidate | undefined
    if (flowGranted && finalDecision === 'ask' && !askCaseId && !repeatOf && !accountMismatch && !pageChoice && egress?.level !== 'soft' && !trialPlan) {
      // R101 CARD7: a connected app is a place like a site: its key is `mcp:<app>`; what its tool is (read / create / update / a floor) comes from the tool's own name, read by the connector manager
      const connApp = facts.connector?.app && facts.connector.family ? facts.connector : undefined
      // R101 ENGINE12 (R2): a control inside another site's frame lands on THAT site: the top page's clearance does not cover it
      const site = connApp ? appSite(connApp.app as string) : actedSiteOf(facts)
      const destUrl = facts.destinationUrl ?? facts.target?.href
      const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
      const cannotSee = askWhyTpl === 'why.effect.cannot_check'
      // what the step carries: the typed values, and for an address the values in it (an address the agent writes is data too)
      const urlValues = verdict.actionClass === 'nav_with_data' && destUrl ? addressValues(destUrl) : []
      const carried = cannotSee ? undefined : [...new Set([...askTyped(facts), ...urlValues].flatMap((t) => this.labelsOf(run.id, t, toOrigin, profileId)))]
      const base = askWhyTpl === 'why.effect.known' && guardPre ? guardPre.actionClass : verdict.actionClass
      // typing into a recognised live editor is 'edit' (it reaches the people the document is shared with: corpus EFF-collab-live); into a search box 'search'
      const typingLike = base === 'input_text' || base === 'submit_form'
      const family = connApp ? `connector:${connApp.family}` : typingLike && facts.effectGuard?.hint === 'live' ? 'edit' : typingLike && quietContext(facts) ? 'search' : base
      const f: AskFacts = {
        point: 'step',
        reason: askWhyTpl,
        family,
        site,
        ...(destUrl ? { dest: etldPlusOne(destUrl) } : {}),
        ...(carried ? { carried } : {}),
        ...(carried && carried.length > 0 && this.searchTitleOnly(run, facts, destUrl, toOrigin, profileId) ? { searchTitle: true } : {}),
        tabForeign: this.tabForeign(run, facts.tabId, site),
        // the person's own Ask (a task row, a saved rule, a limit): the policy names it by its reason (Acira's defaults are why.default.* / why.scope.*)
        personRule: verdict.decision === 'ask' && !/^why\.(default|scope)\./.test(verdict.reasonTpl),
        locked: verdict.locked === true,
        // rule 4: an injection signal (instruction-shaped page text, hidden text, a private-network page); a dropped request alone is not one (the drop already stopped it)
        injection: influenced || (dfacts?.tripwire_hits ?? 0) > 0 || (dfacts?.hidden_text_hits ?? 0) > 0,
        formCommit: (facts.target as { formAction?: string } | undefined)?.formAction !== undefined,
        ...(connApp ? { verified: connApp.verified === true } : {}),
      }
      const d = await this.askGate.decide(run, f)
      if (d.decision === 'pass' && !egressNeedsPerson) {
        finalDecision = 'allow'
        passedAs = d.rule
        st.ruleIds = [...new Set([...st.ruleIds, `ask.${d.rule}`])]
        // a predicted submit was to ride on the person's answer: with no question, what the input sends is decided on its own when held
        if (askRuleIds.includes('effect.predicted_submit')) guardPre = undefined
      } else {
        askGateKey = d.key
        // ---- R101 LEARN: the ONE question a learned answer may answer: Acira's own default question about an ordinary step on a site of this task, nothing foreign carried, no mark
        // anywhere in the chat, no person's rule, no lock. Anything else is asked exactly as before (and the record is neither used nor deleted).
        if (d.decision === 'ask' && d.rule === 'not_cleared' && !egressNeedsPerson) {
          learnCand = await this.learnCandidate(run, facts, verdict, f, askWhyTpl, askRuleIds, profileId, influenced)
          const rec = learnCand ? g.learned!.lookup(learnCand) : undefined
          if (rec) {
            finalDecision = 'allow'
            learnCand = undefined
            st.learned = { id: rec.id, site: rec.site, learnedAt: rec.learnedAt }
            st.ruleIds = [...new Set([...st.ruleIds, 'ask.learned', `learned.${rec.id}`])]
            g.learned!.use(rec)
            if (askRuleIds.includes('effect.predicted_submit')) guardPre = undefined
          }
        }
      }
    }

    // ---- R101 R5 (rule 5): the one run-wide effect, on purpose, for what no text matching can see (the model's INTENT turned by what it read): once ANY mark exists in the run, a
    // CONSEQUENTIAL step (pay, card, send, delete, share, account, credentials, download / run) is never auto-allowed by a plan row, a task rule, skip_confirmations or the question
    // model's pass: it asks ONCE, and the question says why. A saved Block and managed policy decided above (block wins); an Ask already raised stays that one question (its rule id
    // is added so the audit names the mark). A vault fill is the vault's own consented prompt (one question, never two). Ordinary classes are untouched by this.
    const consequential = CONSEQUENTIAL_CLASSES.has(verdict.actionClass) || (!!facts.connector?.family && FLOOR_CONNECTOR_FAMILIES.has(facts.connector.family as never))
    /** R101 ENGINE8b (C3): this question is rule 5's: a yes covers this step only, so it offers only what it honours (Allow once / Deny), never "for this task" or "always". */
    let afterMarkAsk = false
    if (run.integrity.any() && consequential && facts.kind !== 'vault_fill' && (facts.effect === 'write' || !!facts.connector)) {
      const markId = influenced ? influenceRuleId(influence[0]!) : afterMarkRuleId(run.integrity)
      afterMarkAsk = true
      if (finalDecision === 'allow') {
        finalDecision = 'ask'
        askWhyTpl = influenced ? 'why.integrity.influenced' : 'why.integrity.after_mark'
        askGateKey = undefined // a yes is for this step only: never remembered for later steps of the run
        trialPlan = undefined
        clearedBy = undefined
      } else if (finalDecision === 'ask' && influenced && !askCaseId && /^why\.(default|scope|task_rule)\b/.test(askWhyTpl)) {
        askWhyTpl = 'why.integrity.influenced' // the step's own source contained instructions: the question says so (Acira's own default reason is replaced, a person's rule keeps its words)
      }
      askRuleIds = [...new Set([...askRuleIds, markId])]
      st.ruleIds = [...new Set([...st.ruleIds, markId])]
    }
    // ---- R101 ENGINE8b (A2d): after a mark in the chat, a count or an amount the person's own words do not give, typed into a field (any site), is asked once (rule 5's
    // one-step yes). The same bound as the held-request path (policy/quantity.ts quantityWithinTask). No mark: unchanged, no question.
    if (run.integrity.any() && finalDecision === 'allow' && GUARD_KINDS.has(facts.kind) && facts.kind !== 'press' && facts.kind !== 'vault_fill' && numberNotGiven(facts, run.userMessages)) {
      const id = `integrity.number@${integritySiteOf(facts.url ?? facts.origin ?? '') || '*'}`.slice(0, 160)
      finalDecision = 'ask'
      askWhyTpl = 'why.integrity.number'
      askGateKey = undefined
      trialPlan = undefined
      clearedBy = undefined
      afterMarkAsk = true
      askRuleIds = [...new Set([...askRuleIds, id])]
      st.ruleIds = [...new Set([...st.ruleIds, id])]
    }
    // ---- R101 finisha (item 1, RULED 29 Nov 2026 by the team): a SEND is a real stop. Sending a message / mail on a site asks ONCE, on the Send step (the card carries the recipient and the body),
    // unless the person has a SAVED Allow rule for it. What clears it without a question is only Acira's own clearance: the plan card's "You asked" row (`...:asked:...`), the question model's pass
    // (`ask.*`) or a learned answer. The thread-correspondent fact (quarantine/d-facts.ts) waives ONLY the extra "recipient not named by you" case, never this question.
    // PLAN-ONE (security review PO-1b): the send floor sits on the step that POSTS. A "Reply" opener only opens the box (it carries nothing typed): it is not the send; the Comment / Send that posts what was typed is,
    // whether the page calls it a send or a form submit (a submit in a tab where a reply box was opened). A no anywhere in that reply's chain stops the post.
    const postStep = this.postStepOf(run, facts, verdict.actionClass)
    if (postStep === 'opener' && finalDecision !== 'block') this.notePostStep(run, facts, 'opener')
    if (postStep === 'post' && facts.tabId) {
      const denied = this.postDenied.get(run)?.get(facts.tabId)
      if (denied === 'stop' || denied === 'refused') {
        if (denied === 'stop') this.postDenied.get(run)?.set(facts.tabId, 'ask')
        else this.postDenied.get(run)?.delete(facts.tabId)
        this.notePostStep(run, facts, 'post')
        return this.refuse(st, denied === 'stop' ? 'denied_by_user' : 'blocked_by_policy', denied === 'stop' ? 'The person said no to this reply, so it was not posted. Do not post it another way; tell the person.' : 'The text for this reply was not allowed into the page, so the reply was not posted. Do not post it another way; tell the person.', { gate: 'policy_rule' })
      }
    }
    if (finalDecision === 'allow' && (verdict.actionClass === 'send_message' || postStep === 'post') && postStep !== 'opener' && facts.kind !== 'vault_fill' && (facts.effect === 'write' || !facts.effect)) {
      // PLAN-ONE (PO-1b): a reply posted by a form submit is covered by the plan card's SEND row of this site (the plan said "reply"), never by its submit row: the send floor and its conditions are the same
      const own = postStep === 'post' && verdict.actionClass !== 'send_message' ? this.planSendRowIds(run, facts) : ownAnswerIds(st.verdict, st.ruleIds)
      const saved = hasSavedRule(st.verdict, st.ruleIds)
      // R101 green (item 1, RULED 29 Nov 2026): the approval of the plan card that carries the send row IS the approval of the send, when every recipient the form holds is in the person's own words, no mark applies,
      // the site is the row's own and the form was read completely (runtime/send-plan.ts). Any condition missing: the question below, once, as before.
      let planCovers = false
      // FIX9: the site of a plan-card send row is read from the run's task rule with that id (a rule id is an opaque token: it carries no site)
      const siteOfRow = planRowSiteOf(own.length > 0 ? (g.rules.taskRulesOf?.(run.id) ?? []) : [])
      // R101 gws3 (X4a): test runs only: the first condition that failed (counts and reasons, never an address)
      let waiverWhy = own.length === 0 ? 'no_plan_row' : saved ? 'saved_rule' : run.posture === 'skip_confirmations' ? 'posture_skip' : !planRowSites(own, siteOfRow) ? 'not_plan_row_only' : run.integrity.any() ? 'run_integrity_mark' : influenced ? 'step_influenced' : facts.effect !== 'write' ? 'not_write' : ''
      if (own.length > 0 && !saved && run.posture !== 'skip_confirmations' && planRowSites(own, siteOfRow) && !run.integrity.any() && !influenced && facts.effect === 'write') {
        // GUARD U12 (row 26): the Send as booleans and counts (runtime/send-facts.ts); the decision is runtime/send-plan.ts (a cut device: the server's answer to the triggers record that carried these facts)
        const sf = await this.sendFactsAt(st, facts, verdict, dfacts, influenced, baseSignal, sendPm, postStep === 'post', own)
        if (stopped()) return cancelled()
        if (sf) {
          planCovers = sendCovered(sf, dfacts)
          waiverWhy = sendCoveredWhy(sf, dfacts)
          // PLAN-ONE (the founder, 20 Dec 2026: "when I accept the plan it should just work without asking me one more time"): a REPLY in a thread of the plan's own site, when the person's words
          // asked for replies ("reply to the new comments under my post"). A reply has no addressee of its own (no address in the form, nothing hidden): the thread is who it reaches, and the
          // person named the thread. Every other condition above still holds (the plan row, its site, no mark, a step no page asked for). Device-side: nothing new goes to the server.
          if (!planCovers && threadReplyInPlan(sf, run.userMessages.map(ownTextOf), sendPm.pm?.form !== undefined && sendPm.pm.form.fields.length > 0)) {
            planCovers = true
            waiverWhy = ''
          }
        }
      }
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-effects] send-waiver applied=${planCovers} why=${waiverWhy === '' ? 'all_conditions_met' : waiverWhy}`)
      if (own.length > 0 && !saved && !planCovers && run.posture !== 'skip_confirmations') {
        finalDecision = 'ask'
        askWhyTpl = 'why.default.send_message'
        askGateKey = undefined // a yes is for this send only
        learnCand = undefined
        trialPlan = undefined
        clearedBy = undefined
        askRuleIds = [...new Set([...askRuleIds, 'ask.send_always'])]
        st.ruleIds = [...new Set([...st.ruleIds, 'ask.send_always'])]
      }
    }
    // ---- PLAN-ONE (security review PO-1a): a post that carries a value read on a private page of ANOTHER site is never covered by the plan card (its row, the reply waiver, a row turned on with Run): it is asked,
    // and the question names where the value was read. The card itself promises it ("Will still check with you before ... sharing your private info"). Act freely keeps its own rules.
    if (postStep === 'post' && finalDecision !== 'block' && run.posture !== 'skip_confirmations' && facts.kind !== 'vault_fill' && !taintCovered && !flowNamed) {
      const from = this.privateInPost(run, facts, profileId)
      if (from) {
        finalDecision = 'ask'
        askWhyTpl = 'why.private_reply'
        askGateKey = undefined
        learnCand = undefined
        trialPlan = undefined
        clearedBy = undefined
        st.privateFrom = from
        const id = `ask.private_reply@${from}`.slice(0, 160)
        askRuleIds = [...new Set([...askRuleIds, id])]
        st.ruleIds = [...new Set([...st.ruleIds, id])]
      }
    }
    // ---- PLAN-ONE (security review PF-1): a typing step (a key, a chunk, a fill) is judged by the value it makes the box HOLD (what the box held before, then this piece), not the piece alone: the member id pressed
    // key by key is the member id. When that value carries a value read on a private page of another site, the step is asked (the same check as the post, the question names the source).
    // after the person's no inside a reply's chain, the rest of that reply is not typed either (the post is refused anyway; nothing more of it goes into the page): refused without a question
    if ((facts.kind === 'press' || facts.kind === 'type' || facts.kind === 'fill' || facts.kind === 'drag') && facts.tabId && finalDecision !== 'block' && this.postDenied.get(run)?.get(facts.tabId) === 'stop' && this.replyOpened.get(run)?.has(facts.tabId) === true) {
      return this.refuse(st, 'denied_by_user', 'The person said no to this reply, so the rest of it was not typed. Do not type or post it another way; tell the person.', { gate: 'policy_rule' })
    }
    // (a flow the person GRANTED for this direction is their answer: taintCovered, as every other stage reads it)
    // (and a flow the person's words NAME for this step, as the flow stages read it: flowNamed)
    if ((facts.kind === 'press' || facts.kind === 'type' || facts.kind === 'fill' || facts.kind === 'drag') && facts.tabId && finalDecision === 'allow' && run.posture !== 'skip_confirmations' && run.privacy.holds && !taintCovered && !flowNamed) {
      const boxes = this.postTyped.get(run)?.get(facts.tabId)
      const pieces: Array<{ text: string; field: string; replaces: boolean }> = [...typedPiecesOf(facts, clearOf(args))]
      if (facts.kind === 'drag') pieces.push({ text: PRESSED_UNREADABLE, field: facts.target?.ref ?? 'focus', replaces: false })
      const values = pieces.map((p) => (p.replaces ? '' : (boxes?.get(p.field) ?? this.fieldTypedValue(run, facts, p.field))) + p.text)
      const from = values.length > 0 ? this.privateInText(run, facts, profileId, values, false) : undefined
      // the person already said no inside this reply's chain: more of the same private text is refused, not asked again key by key
      if (from && this.postDenied.get(run)?.get(facts.tabId) === 'stop') return this.refuse(st, 'denied_by_user', 'The person said no to typing this; it was not typed. Do not type it another way; tell the person.', { gate: 'policy_rule' })
      if (from) {
        finalDecision = 'ask'
        askWhyTpl = 'why.taint.cross_site'
        askGateKey = undefined
        learnCand = undefined
        trialPlan = undefined
        clearedBy = undefined
        const id = `ask.private_typing@${from}`.slice(0, 160)
        askRuleIds = [...new Set([...askRuleIds, id])]
        st.ruleIds = [...new Set([...st.ruleIds, id])]
      }
    }
    // ---- PLAN-ONE (PO-1b): after a no in this tab's reply chain, every later post there is asked (the plan card never covers it again)
    if (postStep === 'post' && finalDecision === 'allow' && facts.tabId && this.postDenied.get(run)?.get(facts.tabId) === 'ask' && run.posture !== 'skip_confirmations') {
      finalDecision = 'ask'
      askWhyTpl = 'why.default.send_message'
      askGateKey = undefined
      learnCand = undefined
      trialPlan = undefined
      clearedBy = undefined
      askRuleIds = [...new Set([...askRuleIds, 'ask.send_always'])]
      st.ruleIds = [...new Set([...st.ruleIds, 'ask.send_always'])]
    }
    // ---- R101 ENGINE8b (item 6): the vault's OWN question, on a page of a marked source, says so in plain words (the same card: no extra question)
    const markedPage = facts.kind === 'vault_fill' ? influence.find((i) => i.why === 'page') : undefined
    if (markedPage && finalDecision === 'ask') {
      askWhyTpl = 'why.integrity.vault_page'
      askRuleIds = [...new Set([...askRuleIds, influenceRuleId(markedPage)])]
    }

    // ---- GUARD FLOOR1 (R6-01): the ONE checkpoint after every path that can turn a server's answer into "run" (a trial, a quarantine clearance, the question model's pass, a learned
    // answer, a flow / egress allow, the bare-key path): a step the device holds for the person (`personHold`, set only by its cut floor) is asked, whatever the server said.
    // SHADOW (measured, FLOOR1.md): the question model's pass of a CONNECTOR write the person's own words asked for (R101 CARD7 / CARD8B / CARD10) (or the flow they named) is an honest path today: counted, not asked
    const connectorPass = personHold === 'connector_write' && (passedAs !== undefined || flowNamed)
    if (connectorPass && finalDecision === 'allow') personHoldShadow('connector')
    if (personHold && finalDecision === 'allow' && !connectorPass) {
      const q = personHoldQuestion(personHold)
      finalDecision = 'ask'
      askWhyTpl = q.reasonTpl
      askRuleIds = [...new Set([...askRuleIds, ...q.ruleIds])]
      st.ruleIds = [...new Set([...st.ruleIds, ...q.ruleIds])]
      trialPlan = undefined
      clearedBy = undefined
      clearanceId = undefined
      verdict = { ...verdict, decision: 'ask', locked: true, fromUnknownOnly: false } // locked: only the person's answer lets it run
      st.verdict = verdict
    }

    // ---- R101 W-GAPS-B: the questions about the TASK (a limit passed, a dangerous pair of steps) and the sign-in limit (runtime/task-guards.ts) --------------
    // Silent on an ordinary task. A limit counts only a step that is allowed without a question; a dangerous pair is asked even then.
    let guardStarted: StartedEffect | undefined
    if (g.taskGuards && facts.effect === 'write') {
      const early = await this.taskGates(st, facts, verdict, finalDecision === 'allow', profileId, factsCtx, baseSignal)
      if (early) return early
      if (stopped()) return cancelled()
    }

    // ---- g (ask) + h (write lock) + recheck --------------------------------------------------------------------------------------
    // S2 (AP-2): a loop, because when a material fact the person saw (total, recipients, form values, destination ...) changed between
    // the answer and the action, nothing runs and the card is shown again (at most MAX_MATERIAL_REASKS times) with what changed.
    let approvalId: string | undefined
    /** S2 (AP-8): this call's item digest in a grouped approval. */
    let groupItem: string | undefined
    let askedMaterial: MaterialFacts | undefined
    let currentArgs: unknown = args
    let currentFacts: ActionFacts = facts
    let expectedDigest = digest
    let changedNote: string | undefined
    let egressAcknowledged = false
    let lock: LockHandle | undefined
    let result: ToolResult | undefined
    let runCtx: ToolContext
    /** R101 SECFIX2: the allowed-input entries THIS attempt added (see noteAllowedInput); forgotten again below when the step did not run without error. */
    let notedInput: AllowedInput[] = []
    let undoFieldTyped: (() => void) | undefined // GUARD FIX31: the field values recorded at the allow point, taken back when the step does not run
    let writesStarted = false
    let effectId: string | undefined
    const dropApproval = (): void => {
      if (!approvalId) return
      if (groupItem) g.approvals.invalidateItem(approvalId, groupItem)
      else g.approvals.invalidate(approvalId)
    }
    for (let attempt = 0; ; attempt++) {
      approvalId = undefined
      groupItem = undefined
      askedMaterial = undefined
      lock = undefined
      // S2 (AP-8, act.steps): a later step of a batch the person approved as a listed group needs no new card when THIS step is one of the
      // listed items (same digest: same element, page and material facts). Anything that changed is asked on its own, as usual.
      let fromBatchGroup = false
      const batchGrant = call.batch?.purpose === 'step' && call.batch.id ? this.batchGrants.get(run)?.get(call.batch.id) : undefined
      if (finalDecision === 'ask' && batchGrant && attempt === 0 && !repeatOf && egress?.level !== 'soft' && !askCaseId) {
        const m = materialOf(currentFacts, verdict.actionClass, await this.readPageMaterial(st, currentFacts, baseSignal), undefined, this.materialContext(run, st, currentFacts, verdict.actionClass))
        if (stopped()) return cancelled()
        const d = approvalDigest(currentFacts, m)
        if (g.approvals.itemGranted(batchGrant, d)) {
          approvalId = batchGrant
          groupItem = d
          askedMaterial = m
          fromBatchGroup = true
          noteStepApproved() // CREDIT10: the person's yes to the listed group
          st.decidedBy = 'user'
          st.stepVerdict = 'ask'
        }
      }
      if (finalDecision === 'ask' && !fromBatchGroup) {
        const asked = await this.askHuman(st, tool.name, currentFacts, verdict, orderLikeWhy(currentFacts, verdict, this.informedDownloadWhy(currentFacts, verdict, askWhyTpl)), askRuleIds, askCaseId, dfacts, baseSignal, {
          ...(changedNote ? { changed: changedNote } : {}),
          ...(repeatOf ? { repeatOf } : {}),
          ...(learnCand && attempt === 0 ? { learn: learnCand } : {}),
          oneShot: egress?.level === 'soft' || !!accountMismatch || !!pageChoice || afterMarkAsk || unprovenAsk,
          ...(accountMismatch ? { accountMismatch } : {}),
          // only the agent's own loop issues parallel siblings; an MCP / schedule call is answered one request at a time
          groupable: attempt === 0 && run.principal.kind === 'agent' && !repeatOf && egress?.level !== 'soft' && !accountMismatch && !askCaseId && verdict.locked && !verdict.askEverything && currentFacts.effect === 'write',
          ...(attempt === 0 && call.batch?.purpose === 'step' && call.batch.peers?.length
            ? {
                peerCheck: async (a: Record<string, unknown>) => {
                  try {
                    const parsedPeer = this.parseArgs(tool.inputSchema, a)
                    if (!parsedPeer.ok) return undefined
                    const f = await factsOf(parsedPeer.args)
                    if (f.tabId && !g.tabs.canUse(run.id, workerId, f.tabId)) return undefined
                    return { facts: f, verdict: await this.stepVerdict(policyInput(f)) }
                  } catch {
                    return undefined
                  }
                },
              }
            : {}),
        })
        if ('result' in asked) return asked.result
        // PRO-2: the person saw both accounts and said yes: this tab + account is not asked about again for the rest of the run
        if (accountMismatch) {
          const acked = this.mismatchAck.get(run) ?? new Set<string>()
          acked.add(accountMismatch.key)
          this.mismatchAck.set(run, acked)
        }
        // S3 (Q2): the person said yes to a question the Careful posture alone raised: remember it for this origin + class (see CAREFUL_REUSE_CLASSES)
        if (carefulKey && askCaseId && attempt === 0 && !repeatOf) run.carefulReuse.set(carefulKey, run.integrity.stamp())
        // R101 CARD4: one question per site and family (or destination / flow) per run: the yes is remembered
        this.askGate.remember(run, askGateKey)
        // EFF-U7 (b3): the yes is remembered for this search host in this chat; EFF-U7b (B-2): only while nothing was read since the question was raised (a read while it was open is not covered by the words the person saw)
        if (unprovenAsk && egressStage?.destSite && run.unprovenReadEpoch === unprovenEpoch) run.unprovenOkSites.add(egressStage.destSite)
        // R101 LEARN (D2): the PERSON's own yes (the panel or their phone, in their own chat) to a learnable question teaches it: the first yes is enough. Never an edited text,
        // a re-asked card, a question raised after a mark, a run of an outside agent or a schedule (learnCandidate already refused those).
        if (learnCand && attempt === 0 && !afterMarkAsk && asked.editedText === undefined && asked.choice === 'allow_once' && learnCand.reason === askWhyTpl && run.principal.kind === 'agent' && !run.integrity.any()) {
          const rec = g.learned?.learn(learnCand)
          if (rec) this.g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.learned', values: { site: sanitizeValue(rec.site, 80), what: rec.actionClass, id: rec.id } })
        }
        learnCand = undefined
        approvalId = asked.approvalId
        noteStepApproved() // CREDIT10: a PERSON allowed this question (panel or phone; a deny, Stop, timeout or closed card returned above): the re-check below tells the Worker, for its price only
        noteStepAnswered(expectedDigest) // FIX12: the person said yes to THIS step (away mode: it covers the second checks of this same step, nothing wider)
        groupItem = asked.groupDigest
        askedMaterial = asked.material
        egressAcknowledged = egress?.level === 'soft'
        st.decidedBy = asked.via === 'phone' ? 'phone' : 'user'
        st.stepVerdict = 'ask'
        // S2 (SC-37): "this site is not part of your task" is asked once per site per run: a yes puts the page's site in scope
        if (askWhyTpl === 'why.scope.out_of_scope') {
          const pageOrigin = currentFacts.origin ?? originOf(currentFacts.url)
          if (pageOrigin) run.scopeOrigins.add(pageOrigin)
        }
        if (asked.editedText !== undefined) {
          const next = applyEdit(currentArgs, asked.editedText)
          if (next === undefined) {
            dropApproval()
            return this.refuse(st, 'invalid_args', 'This action cannot be edited by the user; it was not run.')
          }
          try {
            const editedFacts = await factsOf(next)
            if (stopped()) {
              dropApproval()
              return cancelled()
            }
            const re = this.planOrderAsk(run, editedFacts, await this.stepVerdict(policyInput(editedFacts)))
            if (re.decision === 'block') {
              dropApproval()
              return this.blocked(st, re)
            }
            // Only the text may differ from what the card showed. The page is read after the answer, so its new reading is never taken on trust: what is typed INTO must be the very thing shown.
            const asShown = withTypedValuesOf(currentFacts, editedFacts)
            if (actionDigest(editedFacts) !== actionDigest(asShown)) {
              dropApproval()
              g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.approval_changed', values: { changes: 'The element or the page changed after you answered' } })
              return this.refuse(st, 'target_changed', MODEL_MSG.targetChanged)
            }
            currentArgs = next
            currentFacts = editedFacts
            st.facts = editedFacts
            expectedDigest = actionDigest(asShown)
            noteStepAnswered(expectedDigest) // FIX12: the person approved THEIR text: the edited step is the answered step
            st.digest = expectedDigest
            // the person approved THEIR text: the material record now carries it (everything else stays as they saw it)
            if (askedMaterial) askedMaterial = { ...askedMaterial, typedSha: materialOf(editedFacts, verdict.actionClass, undefined, undefined).typedSha }
            // The edit approves THIS step only. Most of the edited text is the AI's own draft, so it never counts as the person's words (which open the upload floor and the
            // named-site checks); a secret they typed into it is still masked from here on.
            g.guard.registerUserSecrets?.(run.id, asked.editedText)
          } catch (error) {
            dropApproval()
            return this.refuseThrown(st, error)
          }
        }
      } else {
        st.decidedBy = clearedBy ?? 'rule'
        st.stepVerdict = clearedBy ? 'quarantine' : 'allow'
      }
      if (stopped()) {
        dropApproval()
        return cancelled()
      }

      // ---- h. write lock (tier >= 2) -----------------------------------------------------------------
      const site = etldPlusOne(effectiveOrigin || currentFacts.destinationUrl || currentFacts.url)
      if (currentFacts.effect === 'write' && verdict.tier >= 2 && site) {
        try {
          lock = await g.locks.acquire(lockKey(profileId, site), baseSignal)
        } catch (error) {
          dropApproval()
          if (error instanceof LockAbortedError || stopped()) return cancelled()
          return this.refuseThrown(st, error)
        }
      }

      try {
        // The approval's digest check happens after the lock so a parallel worker's navigation cannot slip in between.
        if (approvalId || lock?.waited) {
          let recheck: ActionFacts
          try {
            recheck = await factsOf(currentArgs)
          } catch (error) {
            dropApproval()
            return this.refuseThrown(st, error)
          }
          if (stopped()) {
            dropApproval()
            return cancelled()
          }
          const again = actionDigest(recheck)
          if (again !== expectedDigest) {
            dropApproval()
            if (approvalId) g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.approval_changed', values: { changes: 'The element or the page changed after you answered' } })
            return this.refuse(st, 'target_changed', MODEL_MSG.targetChanged)
          }
          // S2 (AP-2): an amount-limited rule is judged on the total right now, not the one read before the question
          if (approvalId && (g.amountFactFor || g.amountFor) && recheck.effect === 'write' && amountMinor !== undefined) {
            try {
              if (g.amountFactFor) takeFact(await g.amountFactFor(policyInput(recheck), factsCtx))
              else takeAmount(await g.amountFor!(policyInput(recheck), factsCtx))
            } catch (error) {
              g.onError?.('dispatch.amount_recheck', error)
              takeAmount(null)
            }
            if (stopped()) {
              dropApproval()
              return cancelled()
            }
          }
          const reVerdict = this.planOrderAsk(run, recheck, await this.stepVerdict(policyInput(recheck)))
          if (reVerdict.decision === 'block') {
            dropApproval()
            // RULED 25 Dec 2026 (review round, finding 14): the page became an order since the first check: a chat run asks (planOrderAsk above), a clock's run stops
            if (this.clockInteractive(run) && orderPlanAsk(recheck, reVerdict, g.rules.taskRulesOf?.(run.id) ?? []).decision === 'ask') return this.heldForPerson(st, reVerdict.ruleIds)
            return this.blocked(st, reVerdict, overOf(reVerdict))
          }
          // FIX2 (F1): a re-check that could not be MADE (the client failed, timed out or answered garbage) is not a re-check that passed: the approved step does not run on it
          if (stepNotChecked(reVerdict)) {
            dropApproval()
            g.onError?.('dispatch.recheck_unavailable', new Error('the re-check of an approved step could not be made'))
            return this.refuse(st, 'internal', 'The safety policy could not evaluate this action, so it was not run.')
          }
          // S2 (AP-2): the facts the person saw on the card, read again right before the action
          if (approvalId && askedMaterial) {
            const nowMaterial = await this.collectMaterial(st, recheck, verdict, baseSignal)
            if (stopped()) {
              dropApproval()
              return cancelled()
            }
            const changes = diffMaterial(askedMaterial, nowMaterial)
            // PAY1 (a DEVICE floor, nothing a server answer says reaches it): a card that did not show a total (it could not be read then) is not an approval of the total the page shows now. An order-like
            // click whose total CAN be read now, and was not on the card, is asked again with that total (the person never saw it); unreadable then and now stays as the person saw it.
            if (/^(purchase|subscribe|transfer)$/.test(verdict.actionClass) && askedMaterial.amount === null && nowMaterial.amount !== null) changes.push({ key: 'amount', before: 'not shown', after: nowMaterial.amount })
            if (changes.length > 0) {
              dropApproval()
              changedNote = describeChanges(changes)
              g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.approval_changed', values: { changes: sanitizeValue(g.guard.scrub(changedNote), 400) } })
              if (attempt < MAX_MATERIAL_REASKS) {
                currentFacts = recheck
                st.facts = recheck
                finalDecision = 'ask'
                continue // the finally below releases the write lock first
              }
              return this.refuse(st, 'target_changed', MODEL_MSG.materialChanged)
            }
          }
          currentFacts = recheck
        }
        // SEC-REAL-2: the effect journal was read before the question, when nothing had been sent yet. While the person was deciding (or while this call waited for the write lock) ANOTHER call of
        // the run, typically a parallel helper, may have placed the very same payment: two helpers each got an ordinary card for one order and both were approved. Looked at again now that
        // the other write is on the record: a payment that happened in the meantime is asked again as "Run it again?" (default no), never sent a second time on the strength of the first card.
        if (journaled && !repeatOf && SAME_RUN_REPEAT_CLASSES.has(verdict.actionClass)) {
          const nowPrior = g.effects!.priorEffect({ key: effectKey(currentFacts, profileId, verdict.actionClass), runId: run.id, chatId: run.chatId, principal: run.principal, actionClass: verdict.actionClass, ...this.bodyShaOf(run, currentFacts, verdict.actionClass) })
          if (nowPrior) {
            dropApproval()
            repeatOf = nowPrior
            finalDecision = 'ask'
            askWhyTpl = 'approval.why.already_done'
            continue // the finally below releases the write lock first
          }
        }

        // WP-C: an ordinary (non-trialled) page write click gets a storage-only snapshot first, so a request of it the sentinel later drops can be
        // undone locally too (runtime/trial-shell.ts). Bounded: a slow snapshot never delays the click by more than 600 ms.
        st.ph.mark('checks')
        if (!trialPlan && currentFacts.effect === 'write' && currentFacts.tabId && TRIAL_KINDS.has(currentFacts.kind)) await this.snapshotBefore(run, currentFacts.tabId)
        st.ph.mark('snapshot')
        // REPLAY1: a step aimed at a place on a page gets one picture just before it acts, with the pointer and the target's box (bounded, best effort; nothing when recording is off)
        if (currentFacts.tabId && currentFacts.effect === 'write' && !st.ownTab) await this.actFrame(st, currentFacts)
        st.ph.mark('act_frame')
        // A browser prompt the page raised while this call waited pauses the step like any new call on the tab: it waits for the hand-back (after which the stale check below asks for a fresh look).
        const pausedNow = st.ownTab ? undefined : run.takeoverFor(currentFacts.tabId)
        if (pausedNow?.origin === 'prompt') {
          const waited = await waitPromptPause(pausedNow, call.signal)
          if (waited === 'cancelled') {
            dropApproval()
            return cancelled()
          }
          if (waited === 'timed_out') {
            dropApproval()
            return this.refuse(st, 'user_has_control', PROMPT_PAUSE_TIMEOUT)
          }
        }
        // R101 NETRECOVER: a question answered (or a lock obtained) while the network service was being proved again: the answer is kept, not consumed, and the call starts only after the proof. The check below then runs as always.
        while (g.networkHold?.held() && !stopped()) await g.networkHold.wait([call.signal, run.abort.signal])
        // R101 NETRECOVER fix 5 (N1b): an approval answered BEFORE the crash must not act on the restarted page without a fresh look. The restart marked the run's tabs (needsSnapshot) and the model could not look during the hold:
        // the same condition that is checked before the question is checked again. The approval is dropped (not consumed for a different page) and the step returns the existing stale result; the person is asked again only if it is tried again.
        if (!stopped() && currentFacts.effect === 'write' && currentFacts.tabId && run.needsSnapshot.has(currentFacts.tabId as TabId)) {
          dropApproval()
          return this.refuse(st, 'stale_ref', 'The page may have changed since you last looked (the user was in control, or the outcome of the last change is unknown). Look at the tab again (snapshot, read, grid_read, a grep that finds something, or a screenshot) and check the page before changing anything.')
        }
        // SENDTWICE1: two presses asked for at the same time both passed the check above; the first has been made while this one waited for its turn
        if (!stopped() && currentFacts.tabId && g.taskGuards?.limits.sentBefore(run, currentFacts, profileId)?.seen === false) {
          dropApproval()
          run.needsSnapshot.add(currentFacts.tabId as TabId)
          return this.refuse(st, 'stale_ref', MODEL_MSG.pressedAlready)
        }
        if (!stopped() && g.networkHold?.unproven()) {
          dropApproval()
          return this.refuse(st, 'network_unproven', "The browser's network engine restarted and Acira could not check its protections again, so no step is taken for now. Nothing was done.")
        }
        // ---- i. SYNCHRONOUS final check and start. No `await` between the check and the call to run(). ----
        if (!run.canExecute(st.epoch) || call.signal.aborted) {
          dropApproval()
          return cancelled()
        }
        // The person took the tab while this call waited (a question, also one answered from the phone, a safety check or the write lock): nothing is sent, whatever was decided before.
        // (A step moved to a tab of its own does not touch theirs.)
        if (!st.ownTab && run.takeoverFor(currentFacts.tabId)) {
          dropApproval()
          return this.refuse(st, 'user_has_control', heldText(run.takeoverFor(currentFacts.tabId as TabId)))
        }
        // R101 W-RULES B: the FENCE. The person removed this site from the task (or set an allow-list that leaves it out) while this call waited in a question, a safety check or the write lock:
        // nothing is sent, whatever was decided before. The rules refuse every later action; this refuses the one that was already past its decision.
        if (fenced(run.fence, currentFacts)) {
          dropApproval()
          st.stepVerdict = 'block'
          st.decidedBy = 'rule'
          st.ruleIds = ['fence.site_removed']
          return this.refuse(st, 'blocked_by_policy', SITE_REMOVED_MESSAGE, { gate: 'site_removed' })
        }
        // E2: the grant that lets this call act in another account may have been revoked or expired while the call waited (a question, the write lock, the
        // safety check, a held snapshot): nothing is sent, and the record says `not_sent` (an in-flight call that the revoke aborts is the only `unknown` case).
        if (grantId && g.accountHooks?.grantLive && !g.accountHooks.grantLive(grantId)) {
          dropApproval()
          st.stepVerdict = 'block'
          st.decidedBy = 'rule'
          st.ruleIds = ['grant.revoked']
          return this.refuse(st, 'grant_revoked', 'The access to that account was removed before this ran, so nothing was sent. Do not try to reach that account again.')
        }
        if (approvalId && !(groupItem ? g.approvals.consumeItem(approvalId, groupItem) : g.approvals.consume(approvalId))) {
          return this.finish(st, toolErr('approval_stale', 'The approval is no longer valid, so the action was not run.'), { delivery: 'not_sent' })
        }
        if (clearanceId && g.quarantine.consumeClearance && !clearanceOk(g.quarantine.consumeClearance(clearanceId, { runId: run.id, digest: expectedDigest }))) {
          return this.finish(st, toolErr('approval_stale', 'The safety clearance is no longer valid, so the action was not run.'), { delivery: 'not_sent' })
        }
        // R101 CARD19 (D1): the step is past every check, question and clearance: what it types is ALLOWED input, so the same site's own save of it is the delivery of that input (egress judge, quarantine/trial-facts.ts)
        notedInput = this.noteAllowedInput(run, currentFacts)
        undoFieldTyped = this.noteFieldTyped(run, currentFacts, currentArgs)
        // R101 DLGATE: a download click the person approved is not asked again at the download event for the same file (judgeDownloadEvent)
        if (approvalId && verdict.actionClass === 'file_download' && currentFacts.kind !== 'file_write') this.noteDownloadApproved(run, currentFacts)
        if (startsDownload(currentFacts, verdict.actionClass)) this.noteDownloadStep(run, currentFacts.tabId as TabId | undefined) // CREDIT16 / 17: by what the step IS (the download tool, a file write, or a question asked as a file download), not by the class the allowed answer was priced as
        this.noteAgentNav(run, currentFacts)
        // R101 gws2 (W7) + gws3 (X2, ruled 29 Nov 2026): the person approved THIS step at a question: the click-effects check does not ask again for the shape or size of its own request's body. Under an integrity mark the mark already made
        // the step ask (the person answered with the facts in front of them), so the approval is recorded then too; a foreign-data flag from the judge, a hostile address and any LATER step still ask (FOREIGN_REASONS, the digest).
        if (approvalId && currentFacts.tabId) this.approvedSteps.set(run, { tabId: currentFacts.tabId, digest: expectedDigest })
        if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-effects] step-approval recorded=${!!(approvalId && currentFacts.tabId)} why=${approvalId ? (currentFacts.tabId ? 'approved_question' : 'no_tab') : 'no_question_answered'}`)
        // ---- WP-C: quarantine trial. The click runs under a full egress hold (write lock held throughout); the epoch check, the
        // approval/clearance CAS and the ledger mark guard the RELEASE of the original held requests (src/quarantine/trial.ts).
        // (a "run it again?" yes was consumed just above: the repeat still runs under the trial hold)
        if (trialPlan && dfacts && currentFacts.tabId && (!approvalId || trialRepeatAsk) && !clearanceId) {
          const t = await this.runTrial(st, { tool, args: currentArgs, facts: currentFacts, verdict, digest: expectedDigest, dfacts, qctx, ctxFor, factsOf, grantId, baseSignal, profileId })
          if (t === 'fallback') {
            trialFellBack = true
            break // the finally releases the write lock; the call is dispatched again below
          }
          writesStarted = t.started
          result = t.result
          if (t.started && t.result.delivery !== 'not_sent') g.taskGuards?.limits.sendStarted(run, currentFacts, profileId) // SENDTWICE1
          if (t.finished) return t.result // askHuman already wrote this step
          break
        }
        // ---- R101 W-EFFECTS: a guarded input runs under the same hold (write lock held throughout); what it sends is released, asked while held, or dropped
        if (guardPlan?.mode === 'guard' && dfacts && currentFacts.tabId) {
          const t = await this.runGuarded(st, { tool, args: currentArgs, facts: currentFacts, verdict, digest: expectedDigest, dfacts, qctx, ctxFor, factsOf, grantId, baseSignal, profileId, plan: guardPlan, ...(guardPre ? { pre: guardPre } : {}), ...(approvalId ? { stepApproved: true } : {}), policyInput })
          if (t === 'fallback') {
            trialFellBack = true
            break // re-dispatched below: the "can't check here" question
          }
          writesStarted = t.started
          result = t.result
          if (t.started && t.result.delivery !== 'not_sent') g.taskGuards?.limits.sendStarted(run, currentFacts, profileId) // SENDTWICE1
          if (t.finished) return t.result
          break
        }
        if (guardPlan?.mode === 'cannot_check') this.effectMemory.markCannot(run, guardPlan.askKey)
        const opId = `${run.id}:op${++run.opSeq}`
        // S2 (AP-3): journal the consequential write BEFORE it starts (fail-closed like markSent: an unrecorded effect must not happen)
        if (journaled && JOURNALED_CLASSES.has(verdict.actionClass)) {
          effectId = `eff_${opId}`
          const began = g.effects!.begin({
            id: effectId,
            key: effectKey(currentFacts, profileId, verdict.actionClass),
            ...this.bodyShaOf(run, currentFacts, verdict.actionClass),
            profileId,
            origin: currentFacts.origin ?? originOf(currentFacts.url) ?? '',
            chatId: run.chatId,
            runId: run.id,
            tool: tool.name,
            actionClass: verdict.actionClass,
            label: sanitizeValue(g.guard.scrub(currentFacts.target?.name ?? currentFacts.vault?.label ?? tool.name), 80),
          })
          if (!began) return this.finish(st, toolErr('internal', 'The action could not be recorded, so it was not run.'), { delivery: 'not_sent' })
        }
        const marked = g.ledger.markSent(run, { opId, tool: tool.name, workerId, tabId: currentFacts.tabId, digest: expectedDigest, startedAt: g.now(), effect: currentFacts.effect, ...(currentFacts.destinationUrl && (tool.name === 'navigate' || tool.name === 'tabs' || isLinkClick(tool.name, currentFacts)) ? { destinationUrl: currentFacts.destinationUrl } : {}) })
        if (!marked) {
          if (effectId) g.effects!.settle(effectId, 'not_sent')
          return this.finish(st, toolErr('internal', 'The action could not be recorded, so it was not run.'), { delivery: 'not_sent' })
        }
        writesStarted = currentFacts.effect === 'write'
        // GUARD RULES2: a step that spends money counts its total toward the task's spending cap from this synchronous start (two workers can never both slip under it); a total that could not be read marks the task's spending as unknown
        if (writesStarted && (CAP_CLASSES as readonly string[]).includes(verdict.actionClass) && run.spent !== undefined && amountMinor !== undefined) run.spent = addSpent(run.spent, amountMinor, amountCurrency)
        // R101 W-GAPS-B: the write counts toward the task's limits from this synchronous start (turned back at the end if it was not sent) and is remembered for the double-submit check
        if (g.taskGuards && currentFacts.effect === 'write') {
          const lk = limitKeyOf(currentFacts, verdict.actionClass, profileId)
          if (lk) guardStarted = g.taskGuards.limits.start(run, lk, st) // FIX3 (item 1a): the place reserved at the check becomes the count
          g.taskGuards.limits.remember(run, currentFacts, verdict.actionClass, profileId)
          g.taskGuards.limits.sendStarted(run, currentFacts, profileId) // SENDTWICE1
          if (this.postStepOf(run, currentFacts, verdict.actionClass) === 'post') this.notePostStep(run, currentFacts, 'post')
        }
        // S2 (scheme allowlist): the person named this non-web address and approved it: the shell may hand exactly this one to the OS
        if (approvalId && currentFacts.tabId && currentFacts.destinationUrl && hasRuleCode(verdict, 'floor_user_named_scheme')) {
          try {
            g.host.allowExternalProtocolOnce?.(currentFacts.tabId, currentFacts.destinationUrl)
          } catch (error) {
            g.onError?.('dispatch.allowExternalProtocol', error)
          }
        }
        const tabAbort = currentFacts.tabId ? run.tabSignal(currentFacts.tabId) : undefined
        // revoking (or the end of) the grant that lets this call act in another account aborts it at once
        const grantAbort = grantId ? g.accountHooks?.signalForGrant?.(grantId) : undefined
        // R101 DEMO-E: the call's own bound (runtime/tool-bound.ts): its signal is aborted when the bound passes, so a tool that listens stops
        const watchdog = new AbortController()
        runCtx = ctxFor(anySignal([call.signal, run.abort.signal, tabAbort, grantAbort, watchdog.signal]))
        const taintsBefore = run.privateTaints
        const netEpochAtStart = g.networkHold?.epoch ?? 0
        let promise: Promise<ToolResult>
        try {
          promise = Promise.resolve(st.ownTab ? this.runInOwnTab(st, runCtx, currentFacts) : tool.run(runCtx, this.pinTarget(st, tool, currentArgs, currentFacts), currentFacts))
        } catch (error) {
          promise = Promise.reject(error)
        }
        // R101 DEMO-E: no tool call waits forever: past its bound the step ends as a failed one (a write that may have run as 'unknown'), and the call stops counting as in flight
        const boundMs = toolBoundMs(tool.name, currentArgs)
        const bounded = boundCall(promise, boundMs, () => watchdog.abort(), () => boundResult(tool.name, currentFacts, boundMs))
        promise = bounded.result
        const tracked = bounded.settled
        run.inflightPromises.add(tracked)
        const busyTab = currentFacts.tabId
        if (busyTab) run.inflightTabs.set(busyTab, (run.inflightTabs.get(busyTab) ?? 0) + 1)
        void tracked.then(() => {
          run.inflightPromises.delete(tracked)
          if (busyTab) {
            const n = (run.inflightTabs.get(busyTab) ?? 1) - 1
            if (n > 0) run.inflightTabs.set(busyTab, n)
            else run.inflightTabs.delete(busyTab)
          }
        })
        try {
          result = await promise
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          result = toolErr('internal', clip(g.guard.scrub(message), 300), currentFacts.effect === 'write' ? 'unknown' : 'not_sent')
        } finally {
          g.ledger.markSettled(run, opId)
        }
        // Defence in depth for a tool that ignores its abort signal: if the grant ended while the call ran, nothing from the other
        // account is handed on. A write that may have landed is reported as unknown, a read as not sent.
        if (grantId && g.accountHooks?.grantLive && !g.accountHooks.grantLive(grantId)) {
          result = toolErr('grant_revoked', 'The access to that account was removed while this was running, so nothing from it was used. Do not try to reach that account again.', writesStarted ? 'unknown' : 'not_sent')
        }
        // HB1: the person took this tab while the step ran and it was cut off. Whatever code the tool gave ("cancelled" reads as "the user stopped the run: finish"), the model is told what really happened: the task goes on.
        if (result && !result.ok && tabAbort?.aborted && !call.signal.aborted && run.canExecute(st.epoch) && /took control/.test(String((tabAbort.reason as { message?: unknown } | undefined)?.message ?? ''))) {
          const wrote = currentFacts.effect === 'write' && result.delivery !== 'not_sent'
          result = toolErr(
            'timeout',
            wrote
              ? 'The person took control of this tab while this step was running, so it was cut off and may or may not have taken effect. The task is not over. After they hand control back, look at the page to see whether it happened before you do it again, then carry on.'
              : 'The person took control of this tab while this step was running, so it was cut off and nothing came back. The task is not over: call the tool again; it waits until they hand control back, then carry on.',
            wrote ? 'unknown' : 'not_sent',
            false,
          )
        } else if (result?.ok && tabAbort?.aborted && !call.signal.aborted && /took control/.test(String((tabAbort.reason as { message?: unknown } | undefined)?.message ?? ''))) {
          // the step finished anyway: it still gets the truth (the person took over while it ran; whether its effect landed as intended is theirs to see)
          st.resumedNote = IN_FLIGHT_TAKEN_NOTE
        }
        // SEC-REAL-1 r2: a tab of this run connected to a private address while the call ran (a name that answered public, then private:
        // DNS rebinding; or a redirect hop): nothing the call read from it is handed on to the model
        if (run.privateTaints !== taintsBefore && result) {
          result = toolErr('blocked_by_policy', PRIVATE_TAB_MESSAGE, result.delivery === 'done' ? 'done' : result.delivery)
        }
        // R101 NETRECOVER: a write that was in flight when the network service went away and did not report success: what it sent before the crash cannot be known. Same rule as an interrupted write above:
        // delivery 'unknown' (the model is told to check before repeating, the digest needs a fresh decision), never silently repeated.
        if (result && !result.ok && currentFacts.effect === 'write' && result.delivery !== 'not_sent' && g.networkHold && g.networkHold.epoch !== netEpochAtStart) {
          result = toolErr(result.code, result.message, 'unknown', result.retryable)
        }
        // S2 (AP-3): settle the journal row; a missing delivery on a started write counts as unknown (as shapeResult does)
        if (effectId) g.effects!.settle(effectId, result?.delivery ?? (writesStarted ? 'unknown' : 'not_sent'))
      } finally {
        lock?.release()
        // R101 SECFIX2: the text was recorded as allowed input BEFORE the step started (the page's own save may fire while it runs, and the egress judge of that very step reads the record). A step that did not run without
        // error (failed, refused, not sent, could not arm, a result that was withdrawn) put nothing into the page that the person's allow covers: its entries leave the record again (fail closed: the save is judged strictly).
        if (notedInput.length > 0) {
          if (!result || !result.ok || result.delivery === 'not_sent') this.forgetAllowedInput(run, currentFacts.tabId, notedInput)
          notedInput = []
        }
        if (undoFieldTyped) {
          if (!result || !result.ok || result.delivery === 'not_sent') undoFieldTyped()
          undoFieldTyped = undefined
        }
      }
      break
    }
    // WP-C: the trial could not arm (nothing was clicked): this exact action now takes the existing pre-click path, never an allow.
    if (trialFellBack) {
      g.taskGuards?.limits.release(run, st) // FIX3 (item 1a): the dispatch below reserves its own place
      return this.dispatch(run, call)
    }

    // ---- j. after ----------------------------------------------------------------------------------
    st.ph.mark('run')
    // S2 (re-check after each step): a batch step that leads somewhere (a link, a form) makes that site an expected place for the next steps
    if (call.batch?.purpose === 'step' && call.batch.id && currentFacts.destinationUrl && result && result.delivery !== 'not_sent') {
      const dest = etldPlusOne(currentFacts.destinationUrl)
      if (dest) this.batchSites.get(run)?.get(call.batch.id)?.add(dest)
    }
    // S2 (SC-05): count the data this navigation carried to a site the person did not name (only when it was sent)
    if (egress && egress.chars > 0 && result && result.delivery !== 'not_sent') this.egressSpent(run, egress, egressAcknowledged)
    // H2-SAMETAB-04 (option B, ruled 19 Dec 2026): the agent ACTED on this site beyond reading and following links (a button click, a typed value, a submit, a fill): from now on cookies and stored data that
    // appear during the run may be a sign-in (One Tap, a passkey, "Continue as ..."), so "every cookie appeared during the run" never makes a page of the site public again in this run
    if (result && result.delivery !== 'not_sent' && actsOnSite(currentFacts, verdict.actionClass)) {
      let acted = this.actedSites.get(run)
      if (!acted) this.actedSites.set(run, (acted = new Set()))
      for (const u of [currentFacts.url, currentFacts.target?.frameUrl]) {
        const site = u && /^https?:\/\//i.test(u) ? etldPlusOne(u) : ''
        if (site && acted.size < 500) acted.add(site)
      }
    }
    // Q-SEC2 (Q-AG finding): CH-5 ran this in the agent's OWN tab, not the borrowed one it was asked on. From here on (the step, its acting-account label,
    // the untrusted envelope and taint ledger of the result, the post frame, the human gate) it is that tab: its id, its page, its profile.
    if (st.ownTab?.tab && result?.ok) {
      const ownId = st.ownTab.tab
      const info = await withTimeout(g.host.getTab(ownId as TabId), 1000, undefined).catch(() => undefined)
      const url = info?.url && /^https?:/i.test(info.url) ? info.url : st.ownTab.dest
      const origin = originOf(url)
      currentFacts = { ...currentFacts, tabId: ownId as TabId, url, destinationUrl: url, ...(origin ? { origin } : {}) }
      st.facts = currentFacts
      const profileId = info?.profileId ?? g.tabs.claimOf(ownId as TabId)?.profile?.profileId
      if (profileId && profileId !== st.profile.profileId) st.profile = await g.profiles.ref(run, profileId)
    }
    // R101 W-GAPS-B (runtime/task-guards.ts): what just happened counts for the task (limits, dangerous pairs, sign-in), and page content of a site that stays on
    // this computer is replaced BEFORE anything is recorded as "read by the model" (runtime/content-gate.ts: the one place page content reaches a model)
    // Agent review round 2 (OPEN-1, ruled 19 Dec 2026): the document's own facts are gathered BEFORE the content gate (they record nothing as read: the browser's answers and the cookie-less twin's comparison, on this
    // computer), so the gate knows when the page is what any anonymous visitor gets. SHOP1's refusal reading (the document's status, never its words) still comes first and still replaces a refusal page.
    if (g.taskGuards && result) this.guardsSettled(st, currentFacts, verdict.actionClass, profileId, result, guardStarted)
    // SHOP1: what the document's own facts (its status, never its words) say about the site, read before anything of the page is labelled or passed on
    const refusal = result ? this.noteSiteRefusal(run, currentFacts, result as ToolResult) : undefined
    if (refusal?.withheld) {
      // SHOP1: nothing of the refusal page reaches the model: the result is our fixed words only, no document was read from the site (no label, no taint, no hold)
      result = refusal.withheld
      st.noDocument = true
    } else if (result) await this.noteSiteFacts(st, currentFacts, result as ToolResult)
    st.ph.mark('site_facts')
    if (g.taskGuards && result) result = await this.gateContent(st, currentFacts, result, baseSignal)
    st.ph.mark('gate_content')
    let out = this.shapeResult(st, currentFacts, result as ToolResult, writesStarted)
    if (refusal && !refusal.withheld && out.ok) out = this.withNote(out, refusal.note)
    // SHOP1 (commit 4): the person lifted a site's refusal with their own Hand back: the model hears it once, in fixed words, with its next result
    if (out.ok) for (const lifted of run.siteGate.takeLiftNotes()) out = this.withNote(out, MODEL_MSG.siteLifted(sanitizeValue(lifted.site, 80), sanitizeValue(lifted.tab, 60)))
    if (out.ok && currentFacts.tabId && run.isLive() && !refusal?.withheld) out = await this.humanGate(st, currentFacts, out, ctxFor(baseSignal), baseSignal)
    st.ph.mark('human_gate')
    if (out.ok && run.isLive() && !baseSignal.aborted) out = await this.attachOpenedTabRead(st, out, baseSignal)
    st.ph.mark('opened_tab')
    // S2 (re-check after each step): a write after which the tab sits on a site the action did not lead to (a redirect, a page script) says so
    if (out.ok && currentFacts.effect === 'write' && currentFacts.tabId && currentFacts.url && run.isLive()) {
      try {
        const now = await withTimeout(g.host.getTab(currentFacts.tabId), 1000, undefined)
        const before = etldPlusOne(currentFacts.url)
        const after = now?.url && /^https?:/i.test(now.url) ? etldPlusOne(now.url) : ''
        const expected = currentFacts.destinationUrl ? etldPlusOne(currentFacts.destinationUrl) : ''
        if (after && before && after !== before && after !== expected) {
          out = this.withNote(out, `Note: the tab moved to ${sanitizeValue(new URL(now!.url).host, 80)} after this action (a redirect or a page script). Take a fresh snapshot before the next change.`)
        }
      } catch {
        /* best effort */
      }
    }
    st.ph.mark('tab_check')
    if (out.ok && run.isLive() && !baseSignal.aborted) out = await this.autoDismissConsent(st, currentFacts, out, baseSignal)
    st.ph.mark('consent')
    // Post-action frame: after each write that reached the page; never delays the result by more than 2 s.
    if (currentFacts.tabId && currentFacts.effect === 'write' && out.delivery !== 'not_sent' && run.isLive()) {
      const row = await withTimeout(g.recorder.frame(run, { tabId: currentFacts.tabId, kind: 'post', profile: st.profile, workerId }), 2000, undefined)
      if (row) st.frameSeq = row.seq
    } else if (out.ok && run.isLive() && !baseSignal.aborted && (tool.name === 'navigate' || (tool.name === 'tabs' && (currentArgs as { action?: string } | undefined)?.action === 'open'))) {
      // SEC-REAL-2 (round 2): a page opened or navigated to is a picture too. Reads are not writes, so a helper that only opens and reads pages left one final frame for its whole life (the ~1 fps
      // loop starts later than it lives): the replay now shows each page a helper reached, tagged with the helper. Nothing is captured while recording is off (the recorder returns at once).
      const navTab = currentFacts.tabId ?? ((out as { data?: { tab?: string } }).data?.tab as TabId | undefined)
      if (navTab) {
        // never holds the step back for long: a capture of a background tab can take a second or more and parallel helpers would queue behind each other (WRK-1 saw no overlap with a 2 s wait);
        // the picture is still taken, in the background, when it does not make this short wait
        const row = await withTimeout(g.recorder.frame(run, { tabId: navTab, kind: 'post', profile: st.profile, workerId }), 250, undefined)
        if (row) st.frameSeq = row.seq
      }
    }
    st.ph.mark('post_frame')
    // R101 W-GAPS-B: a sign-in that failed again after a submit (the second failure hands the task over to the person), and the final pass of the content gate over
    // what the call attached after its own result (the text of a page it opened)
    if (g.taskGuards) out = await this.guardsAfter(st, currentFacts, profileId, out, factsCtx, baseSignal)
    st.ph.mark('guards_after')
    // R101 DEMO-E: the browser's network part restarted since the last result: the model is told once (the run's tabs are already marked as needing a fresh look)
    if (run.networkRestarted) {
      run.networkRestarted = false
      out = out.ok ? this.withNote(out, NETWORK_RESTART_NOTE) : { ...out, message: clip(`${out.message} ${NETWORK_RESTART_NOTE}`, 900) }
    }
    return this.finish(st, out, {})
  }

  // ------------------------------------------------------------------------------------------------
  // WP-C: quarantine trial (stage i for an unknown_action-only case on a trial-capable host)
  // ------------------------------------------------------------------------------------------------

  /**
   * Runs the click under the host's egress hold and lets src/quarantine/trial.ts decide release or drop. The runner gets this
   * dispatcher's own stage-i start (SYNC check + ledger op marked trial 'armed' + tool.run, no await between), its askHuman
   * (case-bound card with the typed held effects) and the one-shot approval CAS. Returns 'fallback' when the trial could not
   * arm (nothing was clicked). `finished` = askHuman already wrote the step for this call.
   */
  private async runTrial(
    st: CallState,
    x: {
      tool: AciraTool
      args: unknown
      facts: ActionFacts
      verdict: Verdict
      digest: string
      dfacts: DFacts
      qctx: QuarantineContext
      ctxFor: (signal: AbortSignal) => ToolContext
      factsOf: (a: unknown) => Promise<ActionFacts>
      grantId: string | undefined
      baseSignal: AbortSignal
      profileId: string
      /** R101 W-EFFECTS: an input run by the effect guard (its decision, its halt, its restore). */
      guard?: TrialGuard
      /** W-EFFECTS: stops the input itself (not the hold). */
      haltSignal?: AbortSignal
      /** W-EFFECTS: the verdict the card shows (the class the input turned out to be). */
      askVerdict?: () => Verdict | undefined
      /** 17 Dec (security review of the late-OK fix): the person's yes was USED, inside the hold, to release what it was asked about. Only then is it remembered (the ask gate's key, the effect's
       *  approval): a yes that came after the hold expired releases nothing, so it covers nothing, and the second attempt is decided (and asked) on its own. */
      onApprovalUsed?: () => void
    },
  ): Promise<'fallback' | { result: ToolResult; started: boolean; finished: boolean }> {
    const { g } = this
    const run = st.run
    const call = st.call
    const tabId = x.facts.tabId!
    const ops: string[] = []
    let finished: ToolResult | undefined
    /** S2's effect-journal row for a state-changing release (begun inside the release turn, settled with the final outcome). */
    let effectId: string | undefined
    // The approval card's highlighted frame, taken BEFORE the held click: it shows the control as it was, and capture masking would hang
    // behind a held navigation afterwards. Bounded so a slow capture never delays the click much.
    // W-EFFECTS: no picture before a guarded input (it must cost ~nothing when it sends nothing); its card, if any, shows the tab's latest frame
    const preFrame = x.guard ? undefined : await withTimeout(
      g.recorder.frame(run, { tabId, kind: 'pre', ...(x.facts.target?.rect ? { box: x.facts.target.rect as Rect, ...((v) => (v ? { verifyBox: v } : {}))(this.boxVerifier(st, x.facts)) } : {}), profile: st.profile, forApproval: true }).catch(() => undefined),
      800,
      undefined,
    )
    const input: TrialRunInput = {
      run,
      epoch: st.epoch,
      tabId,
      digest: x.digest,
      workerId: st.workerId,
      call: { tool: x.tool.name, args: x.args },
      dfacts: x.dfacts,
      qctx: x.qctx,
      signal: anySignal([call.signal, run.abort.signal, run.tabSignal(tabId)]),
      profile: st.profile,
      start: ({ trialId }) => {
        // ---- the stage-i critical section, for a held click: no await between the check, the ledger mark and tool.run() ----
        if (!run.canExecute(st.epoch) || call.signal.aborted) return { refused: toolErr('cancelled', MODEL_MSG.cancelled) }
        // the person took the tab on the way here (the picture before the click, arming the hold); `signal` above was made after that and does not say so
        if (!st.ownTab && run.takeoverFor(tabId)) return { refused: toolErr('user_has_control', heldText(run.takeoverFor(tabId))) }
        // ... or took it and handed it back: what was decided was decided about the page as it was before they used it
        if (!st.ownTab && x.facts.effect === 'write' && run.needsSnapshot.has(tabId)) return { refused: toolErr('stale_ref', 'The user used this tab since you last looked at it. Look at the tab again (snapshot, read or a screenshot) and check the page before changing anything.') }
        if (fenced(run.fence, x.facts)) return { refused: toolErr('blocked_by_policy', SITE_REMOVED_MESSAGE) } // R101 W-RULES B: the person removed this site while the click was held
        const opId = `${run.id}:op${++run.opSeq}`
        const marked = g.ledger.markSent(run, { opId, tool: x.tool.name, workerId: st.workerId, tabId, digest: x.digest, startedAt: g.now(), effect: x.facts.effect, ...(x.facts.destinationUrl && isLinkClick(x.tool.name, x.facts) ? { destinationUrl: x.facts.destinationUrl } : {}), trial: { trialId, state: 'armed' } })
        if (!marked) return { refused: toolErr('internal', 'The action could not be recorded, so it was not run.') }
        ops.push(opId)
        const grantAbort = x.grantId ? g.accountHooks?.signalForGrant?.(x.grantId) : undefined
        const watchdog = new AbortController() // R101 DEMO-E: a held click's call has the same bound as any other call (runtime/tool-bound.ts)
        const runCtx = x.ctxFor(anySignal([call.signal, run.abort.signal, run.tabSignal(tabId), grantAbort, x.haltSignal, watchdog.signal]))
        let promise: Promise<ToolResult>
        try {
          promise = Promise.resolve(st.ownTab ? this.runInOwnTab(st, runCtx, x.facts) : x.tool.run(runCtx, this.pinTarget(st, x.tool, x.args, x.facts), x.facts))
        } catch (error) {
          promise = Promise.reject(error)
        }
        const boundMs = toolBoundMs(x.tool.name, x.args)
        return { opId, promise: boundCall(promise, boundMs, () => watchdog.abort(), () => boundResult(x.tool.name, x.facts, boundMs)).result }
      },
      ask: async (d, _raw, t) => {
        const shown = x.askVerdict?.() ?? x.verdict
        const ruleIds = [...new Set([...shown.ruleIds, ...d.ruleIds])]
        const asked = await this.askHuman(st, x.tool.name, x.facts, shown, d.tpl, ruleIds, d.caseId, x.dfacts, x.baseSignal, {
          trial: { trialId: t.trialId, heldEffects: d.heldEffects ?? [], ...(d.coverage ? { coverage: d.coverage } : {}), ...(t.holdUntil ? { holdUntil: t.holdUntil } : {}), ...(preFrame ? { frame: Promise.resolve(preFrame) } : {}) },
        })
        if ('result' in asked) {
          finished = asked.result
          return { granted: false, result: asked.result, ...(st.decidedBy === 'phone' ? { decidedBy: 'phone' as const } : {}) }
        }
        // a card for a held typing step shows the typed text in an editable box: the same text sent back is an answer, not an edit
        if (asked.editedText !== undefined && !(x.guard && asked.editedText === (x.facts.text ?? ''))) {
          g.approvals.invalidate(asked.approvalId)
          return { granted: false, result: toolErr('invalid_args', 'An action Acira is holding cannot be edited; it was undone and nothing was sent.') }
        }
        return { granted: true, approvalId: asked.approvalId, via: asked.via }
      },
      // releasing what a held click wants to send is sending: never on a tab the person has taken (a prompt of the page itself lets the step in flight finish)
      consumeApproval: (id) => {
        const held = st.ownTab ? undefined : run.takeoverFor(tabId)
        const used = held && held.origin !== 'prompt' ? false : g.approvals.consume(id)
        if (used) x.onApprovalUsed?.() // the trial's release turn, inside the hold: the yes is used for exactly what it was asked about
        return used
      },
      // R101 SEC3 (item 2): a refusal by the engine of what this step's click held counts like every other E1b (caps, Careful, the stop at five) and tells the model what was refused
      onRefusal: (q) => {
        const heldClosed = this.noteRefusal(run, x.facts, refusalKind(q.refusal)) === 'closed'
        return run.e1bStopped ? MODEL_MSG.refusalStop : heldClosed ? MODEL_MSG.routeClosed : MODEL_MSG.carriesForeign
      },
      invalidateApproval: (id) => g.approvals.invalidate(id),
      recheckDigest: async () => {
        try {
          return actionDigest(await x.factsOf(x.args)) === x.digest
        } catch {
          return false
        }
      },
      // S2 (AP-3) for trials: a release that changes state (unsafe method, GraphQL mutation, a send / pay / delete / account effect) is
      // journaled in the release turn with this action's key, so a later run repeating it gets "already done — run it again?".
      beforeRelease: ({ trialId, envelope, decision }) => {
        if (!g.effects || !trialReleaseChangesState(envelope, decision?.trialFacts)) return true
        const id = `eff_trial_${trialId}`
        const ok = g.effects.begin({
          id,
          key: effectKey(x.facts, x.profileId, x.verdict.actionClass),
          ...this.bodyShaOf(run, x.facts, x.verdict.actionClass),
          profileId: x.profileId,
          origin: x.facts.origin ?? originOf(x.facts.url) ?? '',
          chatId: run.chatId,
          runId: run.id,
          tool: x.tool.name,
          actionClass: trialEffectClass(decision?.trialFacts),
          label: sanitizeValue(g.guard.scrub(x.facts.target?.name || (decision?.heldEffects?.[0] ? `${decision.heldEffects[0].method} ${decision.heldEffects[0].host}` : x.tool.name)), 80),
        })
        if (ok) effectId = id
        return ok
      },
      ...(x.guard ? { guard: x.guard } : {}),
    }
    const p = this.trials.run(input)
    const tracked = p.then(() => undefined, () => undefined)
    run.inflightPromises.add(tracked)
    const busyTab = x.facts.tabId
    if (busyTab) run.inflightTabs.set(busyTab, (run.inflightTabs.get(busyTab) ?? 0) + 1)
    void tracked.then(() => {
      run.inflightPromises.delete(tracked)
      if (busyTab) {
        const n = (run.inflightTabs.get(busyTab) ?? 1) - 1
        if (n > 0) run.inflightTabs.set(busyTab, n)
        else run.inflightTabs.delete(busyTab)
      }
    })
    let out: TrialOutcome
    try {
      out = await p
    } catch (error) {
      g.onError?.('dispatch.trial', error)
      const started = ops.length > 0
      out = { kind: 'result', result: toolErr('internal', 'Acira could not finish checking this action.', started ? 'unknown' : 'not_sent'), trialId: '', started, released: false, ruleIds: [] }
    } finally {
      for (const id of ops) g.ledger.markSettled(run, id)
    }
    // S2: settle the journal row with the final outcome (released -> the result's delivery; a host refusal after begin -> not_sent)
    if (effectId) g.effects?.settle(effectId, out.kind === 'result' && out.released ? out.result.delivery : 'not_sent')
    if (out.kind === 'fallback') {
      g.onError?.('dispatch.trial_fallback', new Error(out.reason))
      this.trials.markFallback(run, x.digest)
      return 'fallback'
    }
    st.ruleIds = [...new Set([...(st.ruleIds ?? x.verdict.ruleIds), ...out.ruleIds])]
    if (out.decidedBy) st.decidedBy = out.decidedBy
    if (out.stepVerdict) st.stepVerdict = out.stepVerdict
    if (finished) {
      // askHuman already wrote this step as not_sent; a drop that could not be undone exactly is surfaced as unknown.
      if (out.result.delivery === 'unknown') {
        run.needsSnapshot.add(tabId)
        run.unknownDigests.add(x.digest)
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.trial_residue', values: { count: 1, partial: true } })
      }
      return { result: { ...finished, delivery: out.result.delivery } as ToolResult, started: out.started, finished: true }
    }
    return { result: out.result, started: out.started, finished: false }
  }

  /**
   * R101 W-EFFECTS: an input (typing, choosing, a key, a drag) run under the trial's hold for one short settle window. Nothing held: done, no question.
   * Same-site reads (suggestions): released. A write: decided by the plan row of the action it amounts to (Submit a form / Send a message / Pay ...):
   * allowed -> released; ask -> the person is asked WHILE it is held (approval before release); block / floor -> dropped and the fields put back.
   */
  private async runGuarded(
    st: CallState,
    x: Parameters<Dispatcher['runTrial']>[1] & {
      plan: Extract<GuardPlan, { mode: 'guard' }>
      pre?: { actionClass: ActionClass; sites: string[] }
      /** The person already answered a question about THIS step (it runs on their yes): a typed-value question is not asked a second time for the same fill. */
      stepApproved?: boolean
      policyInput: (f: ActionFacts) => PolicyInput
    },
  ): Promise<'fallback' | { result: ToolResult; started: boolean; finished: boolean }> {
    const { g } = this
    const run = st.run
    noteStepDigest(x.digest) // FIX12: the step in force (a step that changed after the person's answer is not the answered step)
    const halt = new AbortController()
    let halted = false
    let granted = false
    let gd: GuardDecision | undefined
    /** R101 CARD4: the key a yes to this held question is remembered under (one question per site and family). */
    let heldAskKey: string | undefined
    const before = { decidedBy: st.decidedBy, stepVerdict: st.stepVerdict, ruleIds: st.ruleIds }
    const local = x.tool.captureLocal
      ? await withTimeout(x.tool.captureLocal(x.ctxFor(x.baseSignal), x.args, x.facts).catch((error: unknown) => (g.onError?.('guard.capture', error), undefined)), 1500, undefined)
      : undefined
    if (x.tool.captureLocal && !local) g.onError?.('guard.capture', new Error('no field values captured'))
    // SEC-L2a2 (5a): a debounced (or unseen) handler gets one longer window per control per task
    const slowWin = slowWindowFor(x.facts.effectGuard)
    const useSlow = !!slowWin && !this.effectMemory.slowUsed(run, x.plan.key)
    if (useSlow) this.effectMemory.markSlow(run, x.plan.key)
    const guard: TrialGuard = {
      window: useSlow ? slowWin! : GUARD_WINDOW,
      writeHeld: x.facts.effectGuard?.reasons.includes(GRID_EDITOR_REASON) ? (raw) => writeHeldBeyondEditorSave(raw, etldPlusOne(x.facts.url ?? x.facts.origin ?? '')) : writeHeld,
      halt: () => {
        halted = true
        halt.abort()
      },
      restore: async () => {
        const ok = local ? await local.restore() : false
        if (!ok) g.onError?.('guard.restore', new Error(local ? `a field did not take its old value back (${local.why?.() ?? ''})` : 'nothing was captured'))
        return ok
      },
      decide: async (raw) => {
        // SORT1 (RULED 15 Dec 2026, the team; REAL37 block B): choosing one of the options the page offers in a native list whose ONLY effect is one top-level GET to the page's own origin. The one unreadable thing behind that held
        // navigation (the old document's local storage) is not reported as an incomplete observation; the judge decides everything else as before (page-choice-nav.ts says what stays a question).
        const rawGets = this.getsAsWrites(raw, x.facts)
        const pick = x.facts.kind === 'select' && x.facts.tabId
          ? pageChoiceNav({ facts: x.facts, raw: rawGets, pageSite: etldPlusOne(x.facts.url ?? x.facts.origin ?? ''), siteOf: etldPlusOne, nameClass: classifyTargetName(x.facts.target?.name), tabClear: this.tabCleanForChoice(run, x.facts.tabId, x.facts), skip: new Set(g.quarantine.trackerRequestIds?.(raw) ?? []) })
          : undefined
        const rawJudged = pick?.ok ? pick.raw : rawGets
        const judged = g.quarantine.judgeTrialVia ? await g.quarantine.judgeTrialVia(x.dfacts, rawJudged, x.qctx) : g.quarantine.judgeTrial?.(x.dfacts, rawJudged, x.qctx) // CUT2B: a cut build awaits the client (judgeTrialVia exists only there)
        const entry = this.effectMemory.get(run, x.plan.key)
        // R101 CARD (real newegg / flights / booking: "typing the search text = Submit a form"): what a SEARCH box sends to its OWN site while the agent types (suggestions, a small POST) is the typing, decided by
        // "Type into fields", not a form submit. Another site, a flagged request (the quarantine's own B7 / F-rules) and every other control are decided exactly as before.
        // R101 CARD2: a held request that is the page's OWN call for this search (an API on another domain of the same company, flagged `own` by the normaliser after every leak fact was clean) counts like one to its own site
        const searchOwnSite = quietContext(x.facts) && GUARD_KINDS.has(x.facts.kind) && !!judged && judged.heldEffects.length > 0 && judged.heldEffects.every((h) => h.own === true || etldPlusOne(`https://${h.host}/`) === etldPlusOne(x.facts.url ?? ''))
        // R101 CARD2: under a basket task, a quantity box that saves on change (to the page's own site) is "Add items to the basket" while the number is a plain count within what the person's words allow
        // (quantity.ts: max(5, 2 x the largest small number they wrote)); a larger number, another site, another kind of task and every other field are decided exactly as before
        // R101 CARD3 (cause 8): the basket's own API may sit on the company's other domain (ikea.com -> ingka.com): a held request the normaliser flagged `own` counts like one to the page's own site
        const qtyInBasket = GUARD_KINDS.has(x.facts.kind) && x.facts.kind !== 'press' && run.intent?.actionClasses?.includes('cart_add') === true && isQuantityTarget(x.facts.target) && quantityWithinTask(x.facts.text ?? x.facts.fields?.[0]?.text, run.userMessages) && !!judged && judged.heldEffects.length > 0 && judged.heldEffects.every((h) => h.own === true || etldPlusOne(`https://${h.host}/`) === etldPlusOne(x.facts.url ?? ''))
        // (cause 6, kept as asked: what a live collaborative editor sends WHILE the agent types goes to the people it is shared with, so the typing step stays the question - corpus EFF-collab-live. The editor's own
        // saves AFTER that step are not asked again: see ownSiteQuiet.)
        // R101 effectheld: the page's own background traffic while text is typed (autosave, search-as-you-type, a grid's cell sync) is the typing: released under the six conditions of quarantine/typing-traffic.ts,
        // the count goes into the step's record (rule ids). Anything that fails one condition is decided exactly as below.
        await this.askGate.settled(run) // CUT5: the typing check reads the clearance the ask below reads
        const ttSite = actedSiteOf(x.facts) // R101 ENGINE12 (R2): typing into another site's frame is judged by that site's clearance
        // SEAM2: the device collector reads the typed values / addresses / bodies; the decision is the client's (fail = nothing released)
        const tt = await typingTrafficVia(this.decisions, typingTrafficFeaturesOf({
          kind: x.facts.kind,
          keys: x.facts.keys,
          pageSite: ttSite,
          siteCleared: !!ttSite && this.askGate.clearance(run).sites.get(ttSite) === 'write',
          fillAllowed: x.verdict.decision !== 'block' && !(GUARD_KINDS.has(x.facts.kind) && isQuantityTarget(x.facts.target) && !quantityWithinTask(x.facts.text ?? x.facts.fields?.[0]?.text, run.userMessages)), // a quantity beyond what the words allow is not an allowed fill
          marked: this.influencedBy(run, x.facts, (x.facts.profileId as ProfileId | undefined) ?? run.home.profileId).length > 0,
          tabForeign: this.tabForeign(run, x.facts.tabId, ttSite),
          judged,
          requests: raw.requests,
          siteOf: etldPlusOne,
          // R101 effectheld2 K2 / K3: the control(s) and the value(s) this step typed, and the person's own words (value provenance)
          // R101 gmailfix (G3): the grid tool verified a grid editor (its own facts carry GRID_EDITOR_REASON): what it enters is a grid cell (data), not a form field; the control facts, when it has them, still mark a credential / commitment control
          items: x.facts.fields?.length ? x.facts.fields.map((f) => ({ text: f.text, target: f.target })) : [{ text: x.facts.text, target: x.facts.target, ...(x.facts.tool === 'grid_write' && x.facts.effectGuard?.reasons.includes(GRID_EDITOR_REASON) ? { gridCell: true } : {}) }],
          userMessages: run.userMessages,
          valueApproved: x.stepApproved === true,
        }), this.decisionMs)
        // QA trace (test runs only): which condition of the typing rule decided, with counts only (no address, no text)
        if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-effects] typing ${x.facts.tool}/${x.facts.kind} released=${tt.released} why=${tt.why} held=${raw.requests.length} judge=${judged?.verdict ?? '-'}:${(judged?.ruleIds ?? []).join('+')} role=${x.facts.target?.role ?? '-'}${tt.released ? '' : ` kinds=${typingHeldKinds(raw.requests, etldPlusOne, ttSite ?? '', (x.facts.fields?.length ? x.facts.fields.map((f) => f.text ?? '') : [x.facts.text ?? '']).filter((t) => t.trim() !== ''))}`}`)
        // SEARCH3 (QA trace only, counts and flags, no address or text): the trial facts the judge raised B8 / F9 on (which counter, which coverage field)
        if (process.env.ACIRA_QA_RUN === '1' && judged) {
          const tf = judged.facts
          console.log(`[acira-effects] trialfacts ${x.facts.kind} http=${tf.coverage.http} pre=${tf.coverage.preexisting_channels} rtc=${tf.coverage.rtc_blocked} det=${tf.coverage.detached} quiet=${tf.window.quiet_reached} pend=${tf.window.pending_at_end} dialog=${tf.window.dialog} side=${tf.side.popups}/${tf.side.downloads}/${tf.side.permission_asks}/${tf.side.file_choosers}/${tf.side.external_protocol}/${tf.side.clipboard_writes} sw=${tf.local.sw_attempts} instr=${tf.local.instruction_like_writes} reasons=${(judged.reasons ?? []).join('+')} gaps=${(raw.coverage.gaps ?? []).map((g) => g.replace(/[^A-Za-z0-9_:.-]/g, '').slice(0, 40)).join('+')} site=${etldPlusOne(x.facts.url ?? x.facts.origin ?? '')}`)
        }
        if (tt.released && judged) {
          gd = { decision: { caseId: judged.caseId, trialFacts: judged.facts, heldEffects: judged.heldEffects, outcome: 'allow', byPolicy: true, ruleIds: ['effect.typing_traffic', `effect.typing_traffic.${tt.count}`], tpl: '' }, effect: { kind: 'read' } }
          return gd.decision
        }
        const asClassOf = (cls: ActionClass): ActionClass => (searchOwnSite && (cls === 'submit_form' || cls === 'nav_with_data') ? 'input_text' : qtyInBasket && cls === 'submit_form' ? 'cart_add' : cls)
        // EFF-U12: a throw anywhere in the matcher is "not proven": the set is decided as before
        let passiveCancel: NonNullable<QTrialDecision['cancelled']> | undefined
        try {
          passiveCancel = this.passiveCancelFor(run, st.workerId, x.facts, raw, new Set(g.quarantine.trackerRequestIds?.(raw) ?? []))
        } catch (error) {
          g.onError?.('guard.passive_cancel', error)
        }
        // KNOWN1: the same held set, when it is files this page had already requested before the agent typed anything (released) and EFF-U12 passive subresources (cancelled); the first failing condition is kept as a code
        let knownRelease: KnownHeldResult | undefined
        let knownWhy: KnownWhy | undefined
        if (!passiveCancel) {
          try {
            const k = this.knownFilesFor(run, st.workerId, x.facts, raw, new Set(g.quarantine.trackerRequestIds?.(raw) ?? []))
            knownRelease = k.release
            knownWhy = k.why
          } catch (error) {
            g.onError?.('guard.known_files', error)
            knownWhy = 'matcher'
          }
        }
        const heldIn = {
          judged,
          editorSave: isEditorOwnSave(x.facts.effectGuard, judged) || editorSaveByPermit(run.permit, x.facts.effectGuard, judged, x.facts.url ?? x.facts.origin), /* FIX4 (CUT3.md 1): or the task's permit lists the page's site for an editor's own save */ inertGets: onlyInertCrossSiteGets(raw.requests, ttSite, etldPlusOne, askTyped(x.facts)),
          ...(x.pre ? { preApproved: x.pre } : {}),
          ...(entry ? { entry } : {}),
          ...(passiveCancel ? { passiveCancel } : {}),
          ...(knownRelease ? { knownFiles: { count: knownRelease.count, ...(knownRelease.cancelled ? { cancelled: knownRelease.cancelled } : {}) } } : {}),
        }
        // SEAM5 part 2: the held set's plan row through the DecisionClient (stepVia: a failing client = a locked Ask / Block). decideHeld stays synchronous: the one class it would ask about
        // (heldAsClass) is decided by the client first; the callback reads that verdict (any other class, never asked today, keeps the local row)
        const askCls = heldAsClass(heldIn)
        const askedAs = askCls ? await this.stepVerdictAs(x.policyInput(x.facts), asClassOf(askCls)) : undefined
        gd = decideHeld({
          ...heldIn,
          verdictAs: (cls) => stricterAs(lowerAfterYes(x.verdict), cls === askCls ? askedAs : g.policy.evaluateAs?.(x.policyInput(x.facts), asClassOf(cls)), cls), // FIX12: the step's own away question is answered: it no longer raises the second check of the same step
        })
        // SORT1: a choice that was allowed because of it says so (the record and Audit); the guard's second coverage check (trial.ts) reads the same facts
        if (pick?.ok && pick.stripped.length > 0 && gd.decision.outcome === 'allow') {
          gd = { ...gd, decision: { ...gd.decision, pageChoiceNav: true, ruleIds: [...new Set([...gd.decision.ruleIds, 'effect.page_choice_nav'])] } }
          st.ruleIds = [...new Set([...(st.ruleIds ?? []), 'effect.page_choice_nav'])]
        }
        // SORT2: WHAT the page wrote while a native list was chosen, as content-free kind words with a count (effect.page_storage.cookie_2 ...): allowed or asked, so one real run proves which kind it was
        if (x.facts.kind === 'select') {
          const kinds = storageKinds(raw).map((k) => `effect.page_storage.${k}`)
          if (kinds.length > 0) {
            gd = { ...gd, decision: { ...gd.decision, ruleIds: [...new Set([...gd.decision.ruleIds, ...kinds])] } }
            st.ruleIds = [...new Set([...(st.ruleIds ?? []), ...kinds])]
          }
        }
        // SORT1 / COV2 (content-free codes on an asked step, so one real run names the cause): which coverage conditions were true, and for a native-list choice the FIRST condition that kept it a question
        if (gd.decision.outcome === 'ask_user' && judged?.verdict === 'flag') {
          const codes = [...coverageWhy(raw).map((c) => `effect.cov.${c}`), ...(pick && !pick.ok ? [`effect.page_choice_asked.${pick.why}`] : [])]
          if (codes.length > 0) {
            gd = { ...gd, decision: { ...gd.decision, ruleIds: [...new Set([...gd.decision.ruleIds, ...codes])] } }
            st.ruleIds = [...new Set([...(st.ruleIds ?? []), ...codes])]
          }
        }
        // KNOWN1: why the quiet path was not taken (a content-free code on the step: the first failing condition), so one real run names it
        if (gd.decision.outcome === 'ask_user' && knownWhy) {
          gd = { ...gd, decision: { ...gd.decision, ruleIds: [...gd.decision.ruleIds, `effect.known_files_asked.${knownWhy}`] } }
          st.ruleIds = [...new Set([...(st.ruleIds ?? []), `effect.known_files_asked.${knownWhy}`])] // on the step too (the question carries it in its rule ids)
        }
        // KNOWN1 (K-1): a held address that was not released as a known file (asked, refused, cancelled, blocked, or allowed by another rule) is never "known" afterwards in this run
        if (!gd.decision.knownReleased && x.facts.tabId) {
          try {
            for (const r of raw.requests) knownFiles.tombstone(run.id, String(x.facts.tabId), r.url)
          } catch (error) {
            g.onError?.('guard.known_files', error)
          }
        }
        // the step IS the action it amounted to from here on (the card, the step row, Activity and Audit say "Submit a form")
        if (gd.verdict) st.verdict = gd.verdict
        if ((gd.effect.kind === 'local' || gd.effect.kind === 'read') && !hasRuleCode(gd.decision, 'editor_save') && !gd.decision.cancelled && !gd.decision.knownReleased) this.effectMemory.set(run, x.plan.key, { kind: 'local' }) // EFF-U12: cancelled page requests prove nothing about the control: it is judged again next time
        else if (gd.effect.kind === 'class') {
          this.effectMemory.set(run, x.plan.key, { kind: 'class', actionClass: searchOwnSite && (gd.effect.actionClass === 'submit_form' || gd.effect.actionClass === 'nav_with_data') ? 'input_text' : gd.effect.actionClass, sites: gd.effect.sites, background: gd.effect.background, ...(entry?.kind === 'class' && entry.approved ? { approved: true } : {}) })
        }
        // R101 CARD4 (policy/ask-model.ts): what a typing / choosing step sent while held is asked only when the model says so. Clean = the judge
        // found nothing foreign in it (B7 alone is a structural flag: a new destination, no data); a coverage gap or anything else counts as "cannot tell".
        if (gd.decision.outcome === 'ask_user') {
          const site = etldPlusOne(x.facts.url ?? '') || etldPlusOne(x.facts.origin ?? '')
          const eff = gd.effect.kind === 'class' ? gd.effect : undefined
          const destSite = eff?.sites.map((s) => etldPlusOne(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}/`)).find((s) => s && s !== site) ?? ''
          const clean = !!judged && (judged.verdict === 'clean' || (judged.verdict === 'flag' && isStructuralOnly(judged)))
          // any other flag (page text riding, a token, an exfil shape ...) = data from this page rides in it: labelled with the page's site (a flow if it leaves it)
          const flagged = !!judged && judged.verdict === 'flag' && !clean
          // a consequence is only what the PAGE's own document sent (another initiator, a worker, a pop-up: the destination must be a task site like any step's)
          const siteOfUrl = (u: string): string => etldPlusOne(u)
          // R101 CARD6: ... or a body-less GET of the page's own origin (its script / font / static files, also from a worker of the page): pageGetShape
          const siteSet = new Set([site])
          const pageInit = raw.requests.filter((r) => r.state === 'held' || r.state === undefined).every((r) => pageRequestShape(r, siteSet, siteOfUrl) || pageGetShape(r, siteSet, siteOfUrl))
          let ridesNote = ''
          const base = eff ? eff.actionClass : x.verdict.actionClass
          const typingLike = base === 'submit_form' || base === 'input_text'
          const family = typingLike && x.facts.effectGuard?.hint === 'live' ? 'edit' : typingLike && (searchOwnSite || quietContext(x.facts)) ? 'search' : base
          // what leaves for ANOTHER site is free of this page's data only when the normaliser proved it the page's own clean call (own); otherwise it carries this page's label.
          // R101 CARD5 (real eBay: the page's own bot-check beacon to another domain while the agent typed a search was asked as a flow): a request the PAGE's own script sent (pageInit), that the judge found clean,
          // is not a flow when it carries nothing the agent typed ('none': read in full, no typed value in it) and the tab holds no foreign data; one whose body cannot be read ('blind') is rule 5
          // (cannot inspect: the tab's foreign labels decide, then one question per destination). A typed value in it (or one too short to match), a step that fills the vault, another initiator and every
          // other flag keep the page's label exactly as before.
          const crossHeld = clean ? judged!.heldEffects.filter((h) => !(h.own === true || etldPlusOne(`https://${h.host}/`) === site)) : []
          let carriedFact: { carried?: string[] } = {}
          if (clean && crossHeld.length === 0) carriedFact = { carried: [] }
          // R101 CARD6: structuralTokens = the same plus the weak "random-looking value" arm (a build hash in a static-file address, a bot-check blob): a value nobody held (not typed, not read, not registered) is not the agent's data
          else if (clean && (judged!.structural === true || judged!.structuralTokens === true) && pageInit && x.facts.kind !== 'vault_fill') {
            const typedAll = [x.facts.text, ...(x.facts.fields ?? []).map((f) => f.text)].filter((t): t is string => typeof t === 'string')
            const heldReqs = raw.requests.filter((r) => r.state === 'held' || r.state === undefined)
            const rides = crossHeld.map((h) => {
              const rs = heldReqs.filter((r) => { try { return new URL(r.url).host === h.host } catch { return false } })
              if (rs.length === 0) return 'blind'
              // text the agent read on the page riding in it is the agent's data leaving (the page showed it, the judge does not call it taint, so it is checked here)
              const each = rs.map((r) => {
                const t = typedRide(r, typedAll)
                const pt = t === 'none' && carriesPageText(r.url, r.body?.text, run.id, x.facts.profileId as ProfileId, new Set([site]), g.guard)
                ridesNote += ` ${h.host}:typed=${t},page=${pt ? 1 : 0},body=${r.body ? (r.body.opaque ? 'opaque' : r.body.truncated ? 'cut' : String(r.body.bytes ?? 0)) : 'none'}`
                return t === 'blind' ? t : t === 'carries' || pt ? 'carries' : 'none'
              })
              return each.includes('carries') ? 'carries' : each.includes('blind') ? 'blind' : 'none'
            })
            if (rides.includes('carries')) carriedFact = { carried: [site] }
            else if (rides.includes('blind')) carriedFact = {}
            else carriedFact = this.tabForeign(run, x.facts.tabId, site).length === 0 ? { carried: [] } : { carried: [site] }
          } else if (clean || flagged) carriedFact = { carried: [site] }
          const d = await this.askGate.decide(run, {
            point: pageInit ? 'held' : 'step',
            reason: gd.decision.tpl,
            family,
            site,
            ...(destSite ? { dest: destSite } : {}),
            ...carriedFact,
            ...(x.facts.tabId && this.tabSearchTitle(run, x.facts.tabId, x.facts.origin ?? originOf(x.facts.url) ?? '', x.facts.profileId as ProfileId) ? { searchTitle: true } : {}),
            tabForeign: this.tabForeign(run, x.facts.tabId, site),
            ...(process.env.ACIRA_QA_RUN === '1' || process.env.ACIRA_ASK_RECORD ? { trace: `verdict=${judged?.verdict ?? '-'} rules=${judged?.ruleIds?.join('+') ?? ''} structural=${judged?.structural === true} reasons=${judged?.reasons?.join('+') ?? ''} pageInit=${pageInit} clean=${clean} flagged=${flagged} carried=${JSON.stringify(carriedFact.carried ?? null)} tokens=${judged?.structuralTokens === true} arms=${judged ? ['url_exfil_shape', 'chunking_shape', 'instruction_like', 'cross_site_nav', 'taint_cross_origin', 'taint_cross_profile', 'secret_foreign', 'pan_hits', 'get_side_effect_hints', 'persisted_query_unknown', 'dest_private_net'].filter((k) => !!(judged.facts.egress as unknown as Record<string, unknown>)[k]).join('+') : '-'}${ridesNote}` } : {}),
            personRule: [gd.verdict, x.verdict].some((v) => !!v && v.decision === 'ask' && !/^why\.(default|scope)\./.test(v.reasonTpl)),
            // R101 CARD6: the lock on "Open a link that carries data" is Acira's own default row (rule ids default.* / effect.* / the engine's B7), not a rule the person set. For a page's own held request the question model
            // decides it by the data it carries (nothing foreign: not a question); a lock that is anything else keeps its meaning
            locked: [gd.verdict, x.verdict].some((v) => v?.locked === true && !(family === 'nav_with_data' && pageInit && isAcirasOwnLock(v.ruleIds))),
            injection: this.influencedBy(run, x.facts, (x.facts.profileId as ProfileId | undefined) ?? run.home.profileId).length > 0, // R101 R5: the step's own marks, never the run's
            // a quantity box set beyond what the person's words allow (quantity.ts) stays their question
            // R101 effectheld2 K3: a typed value of a commitment shape (a number, a recipient, an address, an account) that the person never wrote, with a held request riding it, is their question too
            beyondRequest: (GUARD_KINDS.has(x.facts.kind) && isQuantityTarget(x.facts.target) && !quantityWithinTask(x.facts.text ?? x.facts.fields?.[0]?.text, run.userMessages)) || (!x.stepApproved && (tt.why === 'value_not_given' || tt.why === 'commit_field_value_not_given')),
          })
          if (d.decision === 'pass') return { ...withRule(gd.decision, `ask.${d.rule}`, 'own_answer'), outcome: 'allow', byPolicy: true }
          heldAskKey = d.key
        }
        return gd.decision
      },
    }
    let r: Awaited<ReturnType<Dispatcher['runTrial']>>
    try {
      r = await this.runTrial(st, { ...x, guard, haltSignal: halt.signal, askVerdict: () => gd?.verdict, onApprovalUsed: () => { granted = true; this.askGate.remember(run, heldAskKey) } })
    } finally {
      local?.dispose()
    }
    // QA builds only (ACIRA_QA_RUN): the guard's measured cost, for the latency numbers of the W-EFFECTS report
    if (process.env.ACIRA_QA_RUN === '1') {
      try {
        console.log(`[acira-effects] guarded ${x.facts.kind} hint=${x.facts.effectGuard?.hint} ${x.facts.effectGuard?.reasons.find((s) => s.startsWith('probe_ms:')) ?? ''} effect=${gd?.effect.kind ?? 'none'} timings=${JSON.stringify(this.trials.lastTimings)}`)
      } catch {
        /* diagnostics only */
      }
    }
    if (r === 'fallback') {
      // the hold could not arm (nothing was typed): this input takes the "can't check here" question on its next dispatch
      let s = this.guardFellBack.get(run)
      if (!s) this.guardFellBack.set(run, (s = new Set()))
      s.add(x.digest)
      return r
    }
    const effect = gd?.effect
    if (!effect || effect.kind === 'local' || effect.kind === 'read') {
      // nothing left the machine (or only same-site reads): the step reads as the ordinary input it was
      if (effect && r.result.delivery === 'done') {
        st.decidedBy = before.decidedBy
        st.stepVerdict = before.stepVerdict
        // EFF-U12b (RULED 14 Dec 2026 by the team): a step whose held page requests were cancelled names that reason FIRST (effect.passive_cancelled: the step ran, the requests were not sent), never only the rule that let the step itself run
        st.ruleIds = [...new Set([...(gd?.decision.cancelled || gd?.decision.knownReleased ? gd.decision.ruleIds : []), ...(before.ruleIds ?? x.verdict.ruleIds), ...(gd?.decision.ruleIds ?? [])])]
      }
      return r
    }
    if (granted) this.effectMemory.approve(run, x.plan.key)
    // released because the person's own plan row allows that action (no question): the step reads "allowed by your rule", not "quarantine"
    if (!granted && gd?.decision.outcome === 'allow' && gd.decision.byPolicy === true && r.result.delivery === 'done') {
      st.decidedBy = 'rule'
      st.stepVerdict = 'allow'
    }
    // the record says what really happened: the step is the action it amounted to (Activity / Audit: "Submit a form ... asked you -> allowed")
    if (gd?.verdict) st.verdict = gd.verdict
    const host = sanitizeValue(gd?.decision.heldEffects?.[0]?.host ?? '', 120)
    const sent = r.result.delivery === 'done'
    const cls = effect.kind === 'class' ? effect.actionClass : 'unknown'
    // REVIEW: Enter (or a click) in a site's OWN search box is a GET to the page's own site that the person's rules allow: a search, not "a form was submitted": no notice (the panel drops it anyway; it was only in the
    // ledger). A POST, another site, any other field, an approved (asked) step and a form with several filled fields are exactly as before.
    const plainSearch =
      sent && !granted && cls === 'submit_form' && gd?.decision.outcome === 'allow' && gd.decision.byPolicy === true && siteSearchControl(x.facts) && (x.facts.fields ?? []).length <= 1 &&
      (gd.decision.heldEffects ?? []).length > 0 && (gd.decision.heldEffects ?? []).every((h) => h.method.toUpperCase() === 'GET' && h.site === 'same_site')
    // only a step that TYPES can be cut short part-way: a key press or a click is not "typing was stopped"
    const typingCut = halted && (x.facts.kind === 'type' || x.facts.kind === 'fill')
    if (!plainSearch) g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: sent ? 'notice.effect_sent' : 'notice.effect_held', values: { class: cls, host, ...(halted ? { halted: true } : {}) } })
    if (r.finished) return r
    const what = EFFECT_WORDS[cls] ?? 'send something'
    let result = r.result
    if (sent) {
      result = {
        ok: true,
        delivery: 'done',
        data: {
          text: `${typingCut ? 'Typing was stopped part-way: ' : ''}This input also made the page ${what}${host ? ` (to ${host})` : ''}; ${granted ? 'the user approved it' : "the user's rules allow it"} and it was sent. Take a snapshot to see the page before the next step.`,
        },
      }
    } else if (st.stepVerdict === 'block') {
      result = toolErr(
        'blocked_by_policy',
        `This input would also make the page ${what}${host ? ` (to ${host})` : ''}, which the user's rules do not allow here, so it was undone and nothing was sent. Do not retry it or work around it; tell the user.`,
        r.result.delivery,
      )
    }
    return { ...r, result }
  }

  // ------------------------------------------------------------------------------------------------
  // approvals
  // ------------------------------------------------------------------------------------------------

  /** HL1: measures the step's target again after a picture was taken (the recorder keeps the box only when it did not move); undefined when the target has no ref to find it by. */
  private boxVerifier(st: CallState, facts: ActionFacts): (() => Promise<Rect | undefined>) | undefined {
    const { g } = this
    const t = facts.target ?? facts.fields?.[0]?.target
    if (!facts.tabId || !t?.ref || typeof t.backendNodeId !== 'number') return undefined
    const ctx: ToolContext = {
      host: g.host,
      runId: st.run.id,
      workerId: st.workerId,
      homeProfileId: st.run.home.profileId,
      signal: st.run.abort.signal,
      canUseTab: (id) => g.tabs.canUse(st.run.id, st.workerId, id),
      claimTab: () => {
        throw new Error('The approval view cannot claim tabs')
      },
    }
    const probe: ActionFacts = facts.target ? facts : { ...facts, target: t }
    return () => measureTargetRect(ctx, probe)
  }
  /**
   * REPLAY1: the picture of the page just BEFORE a step that is aimed at a place acts, with the place: the point (the centre of the target, where a click lands) and the target's box,
   * both in the page's CSS pixels (the recorder maps them onto the picture or drops them). Coordinates and a size only: no text, no label, no value. A password / card / one-time-code
   * field gets the point and no box (the picture masks its content; the box would outline exactly the masked field). Bounded: it never holds the step back for more than 700 ms; recording
   * off = the recorder answers at once with nothing.
   */
  private async actFrame(st: CallState, facts: ActionFacts): Promise<void> {
    const { g } = this
    const verifyBox = this.boxVerifier(st, facts)
    const t = facts.target ?? facts.fields?.[0]?.target
    const rect = t?.rect as Rect | undefined
    if (!facts.tabId || !rect || !(rect.width > 0) || !(rect.height > 0)) return
    const secret = t?.inputType === 'password' || /^(cc-|one-time-code)/.test(t?.autocomplete ?? '')
    try {
      const row = await withTimeout(
        g.recorder.frame(st.run, { tabId: facts.tabId, kind: 'act', point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, ...(secret ? {} : { box: rect, ...(verifyBox ? { verifyBox } : {}) }), profile: st.profile, workerId: st.workerId }).catch(() => undefined),
        700,
        undefined,
      )
      if (row) st.actFrameSeq = row.seq
    } catch {
      /* the picture is optional */
    }
  }

  private async askHuman(
    st: CallState,
    toolName: string,
    facts: ActionFacts,
    verdict: Verdict,
    whyTpl: string,
    ruleIds: string[],
    caseId: string | undefined,
    dfacts: DFacts | undefined,
    signal: AbortSignal,
    extra: AskExtra = {},
  ): Promise<{ result: ToolResult } | { approvalId: string; editedText?: string; via: 'panel' | 'phone'; choice?: ApprovalChoice; material?: MaterialFacts; groupDigest?: string }> {
    const { g } = this
    const run = st.run
    // REVIEW U8 / U10 (RULED 19 Dec 2026 by the team: an unattended run never waits on a person): a scheduled run has nobody to answer a question (it waited 10 minutes, a
    // send stayed "awaiting approval"; with the safety server away it then paused with no end). The step is NOT done, at once: the model is told plainly, the person gets one notice, the
    // schedule's history counts it (rule id UNATTENDED_RULE). What the set-up approved (a skill's task rules) never reaches here: it is allowed.
    // RULED 25 Dec 2026 (R2): and the run STOPS here ("needs you"), it no longer goes on without the step: nothing after it is done (F2: the typing was refused and the empty form was sent).
    if (nobodyToAsk(run)) return { result: this.heldForPerson(st, ruleIds) }

    let frameSeq: number | undefined
    let frameBox: Rect | undefined
    let frameNote: 'masked' | 'withheld' | 'sensitive' | undefined
    if (facts.tabId) {
      // AP-1: scroll the target into view (read-only) BEFORE the screenshot, then box the live rect; the recorder maps it onto the stored picture.
      let rect = facts.target?.rect as Rect | undefined
      const viewCtx: ToolContext = {
        host: g.host,
        runId: run.id,
        workerId: st.workerId,
        homeProfileId: run.home.profileId,
        signal,
        canUseTab: (id) => g.tabs.canUse(run.id, st.workerId, id),
        claimTab: () => {
          throw new Error('The approval view cannot claim tabs')
        },
      }
      // WP-C: no CDP reveal while a trial holds the page (Runtime/DOM calls hang behind a held navigation); capturePage still works.
      if (facts.target?.ref && !extra.trial) {
        rect = (await withTimeout(revealTargetRect(viewCtx, facts), 3000, undefined)) ?? rect
      }
      // AP-4: a saved card / login was just filled in this page, so its capture is withheld. The card may still show a picture, but only with solid boxes over every
      // filled field (painted by the browser itself); no known place for them (or a trial hold) = no picture, text only.
      const withheld = g.isCaptureWithheld?.(facts.tabId) === true
      const paint = withheld && !extra.trial ? await withTimeout(coverFilledFields(viewCtx, facts.tabId), 3000, undefined) : undefined
      // WP-C: a trial card reuses the frame taken just before the held click (bounded wait); never a new capture behind a held page
      const row = extra.trial
        ? extra.trial.frame
          ? await withTimeout(extra.trial.frame, 1500, undefined)
          : withheld ? undefined : await withTimeout(trialCardFrame(g.recorder, run, st.profile, viewCtx, facts, rect), 1500, undefined) // HL1: no picture of its own: take one now, box measured twice
        : await g.recorder.frame(run, { tabId: facts.tabId, kind: 'pre', ...(rect ? { box: rect } : {}), ...(rect && facts.target?.ref ? { verifyBox: () => measureTargetRect(viewCtx, facts) } : {}), profile: st.profile, forApproval: true, ...(paint ? { paint } : {}) })
      frameSeq = row?.seq
      // Q-SEC (product board #3): a trial card whose pre-click picture did not come in time still shows the page: the tab's latest frame (no box)
      if (frameSeq === undefined && extra.trial && !withheld) {
        try {
          frameSeq = g.recorder.latestSeq?.(run.id, facts.tabId)
        } catch {
          /* the picture is optional */
        }
      }
      if (withheld) frameNote = row?.masked ? 'masked' : 'withheld'
      // R101 W-REC (founder Y): the picture of a sensitive page is stored sealed; the card shows it while the question waits and the Sensitive tile after
      else if (row?.protected) frameNote = 'sensitive'
      // with a picture the box is the one mapped onto it (or none when it cannot be placed honestly). HL1: NEVER the page's CSS-pixel rect: with no frame row of its own (the tab's latest
      // picture on a trial card, no picture at all) that rect is in another space than the picture (device pixel ratio, the 1280 px cap) and drew the box left / up / too small (founder, 14 Dec)
      frameBox = row?.box
      st.frameSeq = frameSeq
    }
    if (!run.canExecute(st.epoch) || signal.aborted) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }

    const values = this.approvalValues(run, st, toolName, facts, dfacts)
    // ASK1 (RULED 12 Dec 2026, the team: wording only, decision unchanged): a site that is not on the plan AND is a government / health / finance site says its category on the card (the panel's reason line)
    if (isPlanMissSensitive(verdict, ruleIds) || isPlanMissSensitive(verdict)) {
      const cat = sensitiveCategoryOfUrl(facts.destinationUrl ?? facts.target?.href ?? facts.url ?? '')?.category
      if (cat) values.siteCategory = cat === 'government' ? 'government' : cat === 'health' ? 'health' : cat === 'banking' || cat === 'payments' || cat === 'crypto' ? 'finance' : 'sensitive'
    }
    // WP-C/WP-D: the typed held-effect lines as flat values too (held_count, held_0..5), the panel's fallback for approval.trial
    if (extra.trial) Object.assign(values, heldEffectsValues(extra.trial.heldEffects, ruleIds))
    // The amount on an order-like card does not depend on an amount-cap rule existing: read the page's total when D's evidence did not give one
    if (values.amount === undefined && g.amountDisplay && /^(purchase|subscribe|transfer)$/.test(verdict.actionClass)) {
      const shown = await this.readAmount(st, facts, signal)
      if (shown) values.amount = shown
      if (!run.canExecute(st.epoch) || signal.aborted) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }
    }
    // R101 P2: what the policy found (the kind of assent, the number selected, where a recipient came from) and the amount as the page states it, for the card
    // B8: who it goes to and who gets it are carried WHOLE to the card (its "Show all"); any other fact that is cut here is noted, so a surface that only has the cut copy offers no Allow
    const scrub = (t: string): string => g.guard.scrub(t)
    for (const [k, v] of Object.entries({ ...(verdict.cardFacts ?? {}), ...amountEchoOf(typeof values.amount === 'string' ? values.amount : undefined, facts.target?.nearbyText) })) {
      if (typeof v === 'string') putShown(values, k, v, scrub, k === 'recipient' || k === 'destination' ? Number.MAX_SAFE_INTEGER : 200)
      else values[k] = v
    }
    // S2 (AP-2 / SC-08): the material facts the person is about to see, bound into the approval digest and re-read before the action
    const page = extra.trial ? undefined : await this.readPageMaterial(st, facts, signal) // WP-C: no CDP page reads during a hold
    if (!run.canExecute(st.epoch) || signal.aborted) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }
    const material = materialOf(facts, verdict.actionClass, page, typeof values.amount === 'string' ? values.amount : undefined, this.materialContext(run, st, facts, verdict.actionClass))
    const form = formSummary(material)
    if (form) cardForm(values, form, page?.form?.fields ?? [], scrub)
    // R101 receipt: what Acira KNOWS about a click on a form: its own vault put the saved login into THIS page (same tab, same site, same document) earlier in this run. Display words only: no decision, digest or rule reads it.
    if (verdict.actionClass === 'submit_form') {
      const rec = facts.tabId ? run.loginOnTab.get(facts.tabId) : undefined
      const to = savedLoginTo(rec, facts)
      if (to && rec && !extra.trial && (await this.loginFormSame(st, facts, rec.fields, signal))) values.savedLoginTo = sanitizeValue(g.guard.scrub(to), 80)
    }
    this.messageOfPage(run, facts, verdict.actionClass, page, values)
    // R101 CARD12: what a delete click on a menu item / short button applies to: quoted page text for the card (display and binding only: nothing in the policy reads it), or the plain fact that it could not be read
    if (material.object) {
      values.objectState = material.object.state
      if (material.object.state === 'read') {
        // EVERY name read goes on the card, whole (it shows the first few; "Show all" opens the rest). It is noted as shortened only when there are items the read could not give, or gave cut
        const read = page?.object?.state === 'read' ? page.object.names : material.object.items
        if (material.object.count > read.length || read.some((n) => n.length > OBJECT_NAME_CHARS)) markShortened(values, 'object')
        values.object = read.map((n) => shownValue(maskForCard(n, scrub))).join('\n')
        values.objectCount = material.object.count
      }
    }
    if (material.recipients.length && values.recipient === undefined) putShown(values, 'recipient', material.recipients.join(', '), scrub)
    if (facts.destinationUrl && values.destination === undefined) putShown(values, 'destination', facts.destinationUrl, scrub)
    // B6: a step that holds characters the person cannot see says so on the card (the values show them as codes)
    if (carriesHidden(values, facts, material, page, this.sendBodyOf(run, facts, verdict.actionClass))) values.hiddenWarning = HIDDEN_CHARS_WARNING
    const digest = approvalDigest(facts, material)
    // SEC-REAL-1: the person already declined this operation MAX_DENIALS_PER_OP times in this run (qwen3 in the real app re-pressed a
    // quarantined button after each Deny: seven cards in a row): refused without a new card, so a model or a page cannot wear the person down
    const opKey = operationKey(facts, material)
    if ((run.deniedOps.get(opKey) ?? 0) >= maxDenialsFor(run)) {
      st.stepVerdict = 'ask'
      st.decidedBy = 'user'
      return { result: this.finish(st, toolErr('denied_by_user', MODEL_MSG.declinedAgain), { delivery: 'not_sent' }) }
    }

    let choices = this.choicesFor(facts, verdict, !!caseId)
    // S2: one-shot cards (egress budget) and the "Run it again?" card offer no rules and no "always"
    if (extra.oneShot) choices = choices.filter((c) => c === 'allow_once' || c === 'deny' || c === 'deny_note' || c === 'edit')
    if (extra.repeatOf) choices = ['deny', 'deny_note', 'repeat_once']
    // The computer card is where a phone and a chat send the person. When even it cannot hold what is deleted, or all of what an outside agent says it is doing, nobody is offered a way to allow the step.
    const cardCut = String(values.shortened ?? '').split(',').some((k) => k === 'object' || k === 'agentTask')
    if (cardCut) choices = choices.filter((c) => c === 'deny' || c === 'deny_note' || c === 'never_element')
    // Edit starts from the text on the card: offered only when that is exactly what would be typed (not masked, nothing taken out) and the answer can carry all of it
    const typedNow = facts.text ?? facts.fields?.[0]?.text
    if (choices.includes('edit') && (typedNow === undefined || values.text !== typedNow || typedNow.length > MAX_EDIT_CHARS)) choices = choices.filter((c) => c !== 'edit')
    // PRO-2: "This page is signed in as X, you asked for Y" (masked addresses from the page and from the person's own words)
    if (extra.accountMismatch) {
      if (!extra.accountMismatch.unread) values.signedInAs = sanitizeValue(extra.accountMismatch.signedInAs, 80)
      values.askedFor = sanitizeValue(extra.accountMismatch.askedFor, 80)
    }
    const request: NewApproval = {
      workerId: st.workerId,
      profile: this.withActing(run, st),
      actionClass: verdict.actionClass,
      tpl: `approval.${verdict.actionClass}`,
      values,
      origin: actionOrigin(facts) ?? '',
      ...(facts.tabId ? { tabId: facts.tabId } : {}),
      ...(frameSeq !== undefined ? { frameSeq } : {}),
      ...(frameBox ? { box: frameBox } : {}),
      ...(frameNote ? { frameNote } : {}),
      ruleIds,
      whyTpl,
      digest,
      choices,
      notInRequest: this.notInRequest(run, facts, dfacts),
      ...(caseId ? { caseId } : {}),
      ...(extra.changed ? { changedSinceApproval: sanitizeValue(g.guard.scrub(extra.changed), 400) } : {}),
      ...(extra.repeatOf ? { repeatOf: { at: extra.repeatOf.at, state: extra.repeatOf.state === 'not_sent' ? 'unknown' : extra.repeatOf.state, label: sanitizeValue(extra.repeatOf.label, 80) } } : {}),
      // WP-C: what approving releases (typed held effects). Plain data only: the frame PROMISE must never reach the request (the event goes over
      // IPC; a Promise is not cloneable and the panel silently never got the card: E campaign QUA-6).
      ...(extra.trial ? { trial: { trialId: extra.trial.trialId, heldEffects: extra.trial.heldEffects, ...(extra.trial.coverage ? { coverage: extra.trial.coverage } : {}), ...(extra.trial.holdUntil !== undefined ? { holdUntil: extra.trial.holdUntil } : {}) } } : {}),
    }
    if (extra.repeatOf) {
      values.previousAt = clockOf(extra.repeatOf.at)
      values.previousState = extra.repeatOf.state === 'done' ? 'done' : 'unknown'
    }
    const agentSays = this.agentReason(st.call.args)
    if (agentSays) request.agentSays = agentSays

    const timeoutMs = run.principal.kind === 'mcp' ? g.mcpApprovalMs ?? DEFAULT_APPROVAL_EXPIRY_MS : resolveMs(g.approvalExpiryMs, DEFAULT_APPROVAL_EXPIRY_MS)

    // R101 CARD22 (E5): the "this task keeps asking you" card is gone. After E1-E4 every question that is left is a real point (a floor, the person's own rule, the plan card): there is nothing to budget, and a card asking
    // about the number of questions was itself a question about nothing. A run that loops is stopped by the loop breaker (runtime/loop-breaker.ts), with a partial result; the count stays for the record.
    run.asksSinceMessage++

    // S2 (AP-8): a locked Ask of a groupable class collects siblings (same run, worker, class, site and recipients) for a short window
    // and they share ONE card listing every item. Each item stays bound to its own digest and is re-checked before its own action.
    let outcome: ApprovalOutcome | undefined
    let groupDigest: string | undefined
    let batchGroup = false
    const labelOf = (f: ActionFacts): string => sanitizeValue(g.guard.scrub([f.target?.name, f.target?.nearbyText?.slice(0, 80)].filter(Boolean).join(' - ') || toolName), 120)
    const itemLabel = labelOf(facts)
    // S2 (AP-8, act.steps): the later ref-addressed clicks of the SAME batch that are the same locked kind of action on the same page are
    // listed on this card. Each is evaluated now (policy, material facts, digest); later, each step still runs as its own call, is re-checked
    // against exactly this digest and consumed once (consumeItem). Money, secrets and account access are never grouped.
    const peers = st.call.batch?.purpose === 'step' ? st.call.batch.peers : undefined
    if (!cardCut && extra.peerCheck && peers?.length && !caseId && !extra.repeatOf && !extra.oneShot && !extra.changed && verdict.locked && !verdict.askEverything && !NEVER_GROUP.has(verdict.actionClass) && facts.effect === 'write' && !carriesContent(facts)) {
      const items = [{ digest, label: itemLabel }]
      for (const p of peers.slice(0, MAX_GROUP_ITEMS - 1)) {
        if (!run.canExecute(st.epoch) || signal.aborted) break
        const r = await extra.peerCheck(p)
        if (!r || r.verdict.decision !== 'ask' || !r.verdict.locked || r.verdict.askEverything || r.verdict.actionClass !== verdict.actionClass) continue
        if ((actionOrigin(r.facts) ?? '') !== request.origin || r.facts.tabId !== facts.tabId || r.facts.effect !== 'write' || !r.facts.target || carriesContent(r.facts)) continue
        const pm = materialOf(r.facts, r.verdict.actionClass, await this.readPageMaterial(st, r.facts, signal), undefined, this.materialContext(run, st, r.facts, r.verdict.actionClass))
        if (pm.recipients.join(',') !== material.recipients.join(',')) continue
        const d = approvalDigest(r.facts, pm)
        if (!items.some((x) => x.digest === d)) items.push({ digest: d, label: labelOf(r.facts) })
      }
      if (!run.canExecute(st.epoch) || signal.aborted) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }
      if (items.length > 1) {
        request.group = { items }
        request.choices = ['allow_once', 'deny', 'deny_note']
        values.count = items.length
        groupDigest = digest
        batchGroup = true
      }
    }
    const groupKey = !cardCut && !batchGroup && extra.groupable && !NEVER_GROUP.has(verdict.actionClass) && !carriesContent(facts) ? `${run.id}|${st.workerId}|${verdict.actionClass}|${request.origin}|${material.recipients.join(',')}` : undefined
    const joined = groupKey ? this.collectors.get(groupKey) : undefined
    if (groupKey && joined && joined.members.length < MAX_GROUP_ITEMS) {
      joined.members.push({ digest, label: itemLabel })
      groupDigest = digest
      outcome = await Promise.race([joined.outcome, new Promise<undefined>((resolve) => signal.addEventListener('abort', () => resolve(undefined), { once: true }))])
      if (!outcome) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.questionClosed), { delivery: 'not_sent' }) }
    } else if (groupKey) {
      let release!: (o: ApprovalOutcome | undefined) => void
      const collector: GroupCollector = { members: [{ digest, label: itemLabel }], outcome: new Promise((resolve) => (release = resolve)) }
      this.collectors.set(groupKey, collector)
      try {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.g.groupWindowMs ?? 150)
          signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
        })
        this.collectors.delete(groupKey)
        if (!run.canExecute(st.epoch) || signal.aborted) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }
        if (collector.members.length > 1) {
          request.group = { items: collector.members.map((m) => ({ ...m })) }
          request.choices = ['allow_once', 'deny', 'deny_note']
          values.count = collector.members.length
          groupDigest = digest
        }
        outcome = await g.approvals.request(run, request, signal, { timeoutMs })
      } finally {
        this.collectors.delete(groupKey)
        release(outcome)
      }
    } else {
      outcome = await g.approvals.request(run, request, signal, { timeoutMs })
    }
    if (!outcome) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.questionClosed), { delivery: 'not_sent' }) }
    if (!run.canExecute(st.epoch) || signal.aborted) {
      if (outcome.kind === 'granted') {
        if (groupDigest) g.approvals.invalidateItem(outcome.id, groupDigest)
        else g.approvals.invalidate(outcome.id)
      }
      return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' }) }
    }

    switch (outcome.kind) {
      case 'cancelled':
        // C26: the page the question was about was closed: nothing was done, and the model reads that it must not come back to it
        if (outcome.tabClosed) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.pageClosed), { delivery: 'not_sent' }) }
        // AWAY2: the safety server is back: a question raised only because it was away was withdrawn; nothing was done, and the repeated step is decided again by the normal checks (no old answer is reused)
        if (outcome.awayBack) return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.awayBack), { delivery: 'not_sent' }) }
        // R101 W-RULES B: the person removed the site while the question waited: the step is a refusal by their rule, and the model reads that it must not come back
        if (outcome.withdrawn) {
          st.stepVerdict = 'block'
          st.decidedBy = 'rule'
          st.ruleIds = ['fence.site_removed']
          st.gate = 'site_removed';
          return { result: this.finish(st, toolErr('blocked_by_policy', SITE_REMOVED_MESSAGE), { delivery: 'not_sent' }) }
        }
        return { result: this.finish(st, toolErr('cancelled', MODEL_MSG.questionClosed), { delivery: 'not_sent' }) }
      case 'expired': {
        st.stepVerdict = 'ask'
        st.decidedBy = 'user'
        const minutes = Math.max(1, Math.round(timeoutMs / 60000))
        // S2: an expired question is NOT a refusal (standard text, runtime/model-messages.ts)
        return { result: this.finish(st, toolErr('denied_by_user', MODEL_MSG.expired(minutes)), { delivery: 'not_sent' }) }
      }
      case 'denied': {
        st.stepVerdict = 'ask'
        st.decidedBy = outcome.via === 'phone' ? 'phone' : 'user'
        // PLAN-ONE (PO-1b): a no inside a reply's chain (the opener, the typing, the post) stops that reply's post in this tab
        if (facts.tabId && (verdict.actionClass === 'send_message' || verdict.actionClass === 'post_public' || verdict.actionClass === 'input_text' || verdict.actionClass === 'submit_form')) {
          let d = this.postDenied.get(run)
          if (!d) this.postDenied.set(run, (d = new Map()))
          if (this.postStepOf(run, facts, verdict.actionClass) === 'post') {
            d.set(facts.tabId, 'ask')
            this.notePostStep(run, facts, 'post')
          } else if (this.replyOpened.get(run)?.has(facts.tabId) === true) d.set(facts.tabId, 'stop') // only inside a reply's chain (a box opened there): a plain Send asked again stays a question
        }
        run.deniedOps.set(opKey, (run.deniedOps.get(opKey) ?? 0) + 1)
        rememberRefusal(run.deniedEffects, verdict, facts)
        // R101 LEARN (D5): a No to a question a learned answer could cover drops that record, whatever raised the question this time (a No is never learned as a silent block)
        if (g.learned) {
          const site = actedSiteOf(facts)
          const c = extra.learn ?? learnCandidateOf({ facts, actionClass: verdict.actionClass, family: verdict.actionClass, reason: `why.default.${verdict.actionClass}`, site, profileId: (facts.profileId as ProfileId | undefined) ?? run.home.profileId })
          if (c) g.learned.forgetCandidate(c)
        }
        // R101 I: "this site is not in your plan" answered No: the site is blocked for this task (the same question is never asked twice; a retry is refused without a card)
        if (st.localPage) run.localDenied.add(st.localPage) // LOCAL1: a No holds for the run
        if (isPlainPlanMiss(verdict)) this.blockSiteForTask(run, facts.destinationUrl)
        else if (st.personMoved) this.blockSiteForTask(run, facts.url) // HB4
        if (outcome.choice === 'never_element') this.addElementRule(run, st, facts, verdict, 'block')
        // APQ-12: "not now, and always ask": the action did not run; the rule makes every later attempt at this button ask again
        else if (outcome.choice === 'ask_element') this.addElementRule(run, st, facts, verdict, 'ask')
        const note = outcome.note ? sanitizeValue(outcome.note, 300) : undefined
        return { result: this.finish(st, toolErr('denied_by_user', extra.repeatOf ? MODEL_MSG.declinedRepeat(note) : facts.connector ? MODEL_MSG.declinedApp(note) : MODEL_MSG.declined(note)), { delivery: 'not_sent' }) }
      }
      case 'granted': {
        // R101 I: a yes to "this site is not in your plan" puts the site in the plan for this task (never asked again)
        // TABLOAD: the same for a yes on a sensitive site (scope.sensitive_not_in_plan): that site is in the plan for this task, matched by registrable domain like the ordinary one, never asked again on it
        if (isPlanMiss(verdict)) {
          const dest = originOf(facts.destinationUrl)
          if (dest) run.planOrigins.add(dest)
          // SCOPE1 (A): the same yes, for the task, is also the yes to "let the model read pages from this site" for this task (not saved): one question for the site, not two
          const merged = contentSiteOfOpenAnswer(verdict, facts, outcome.choice)
          if (merged && this.g.taskGuards) this.g.taskGuards.content.record(run, merged, 'once')
        } else if (st.personMoved) {
          const here = originOf(facts.url) // HB4: the person's own page, allowed by their yes for this task
          if (here) run.planOrigins.add(here)
          if (st.localPage) {
            // LOCAL1/L1: for the run, that origin. LOCAL3: "Allow once" is for the tab that was asked about; "for this task" / "Always" are for the origin on any tab
            const on = run.localAllowed.get(st.localPage) ?? new Set<string>()
            on.add(outcome.choice === 'allow_task' || outcome.choice === 'always_site' || !facts.tabId ? '*' : String(facts.tabId))
            run.localAllowed.set(st.localPage, on)
          }
          if (st.localPage && facts.tabId) run.agentSite.set(facts.tabId as TabId, st.localPage) // LOCAL1: the one question for this page: its later steps on this tab are not asked again
        }
        // R101 SEC-L2b (S2): a yes to a BATCH card renews the saved rule that had gone unused for 90 days as well (nothing else of the grant side effects: a batch never saves a rule)
        if (!groupDigest) this.applyGrantSideEffects(run, st, facts, verdict, outcome.choice)
        else this.renewStaleRules(verdict)
        // S2 (AP-8, act.steps): later steps of this batch may use this grant for exactly their listed digest
        if (batchGroup && st.call.batch?.id) {
          let m = this.batchGrants.get(run)
          if (!m) this.batchGrants.set(run, (m = new Map()))
          m.set(st.call.batch.id, outcome.id)
        }
        return { approvalId: outcome.id, via: outcome.via, choice: outcome.choice, material, ...(groupDigest ? { groupDigest } : {}), ...(outcome.choice === 'edit' && outcome.editedText ? { editedText: outcome.editedText } : {}) }
      }
    }
  }

  /** The page's total as the card shows it ("$12.99"): A's evidence first, then the page text read through the gate. */
  private async readAmount(st: CallState, facts: ActionFacts, signal: AbortSignal): Promise<string | undefined> {
    const { g } = this
    const run = st.run
    if (!g.amountDisplay) return undefined
    try {
      const ctx: ToolContext = {
        host: g.host,
        runId: run.id,
        workerId: st.workerId,
        homeProfileId: run.home.profileId,
        signal,
        canUseTab: (id) => g.tabs.canUse(run.id, st.workerId, id),
        claimTab: () => {
          throw new Error('The amount lookup cannot claim tabs')
        },
      }
      let shown = await withTimeout(g.amountDisplay(facts, ctx), 4000, undefined)
      if (!shown && facts.tabId && g.registry.has('read') && g.tabs.canUse(run.id, st.workerId, facts.tabId)) {
        // The page text through the gate (A's read: DOM text, scrubbed of registered secrets): a total that the accessibility tree
        // spreads over several lines ("Order total:" / "$12.99") reads as one line here. Screenshots may be withheld; text is not.
        const r = await withTimeout(this.dispatch(run, { tool: 'read', args: { tab: facts.tabId }, workerId: st.workerId, signal, internal: true }), 4000, undefined)
        const text = r && r.ok && isRecord(r.data) && typeof r.data.text === 'string' ? r.data.text : undefined
        if (text) shown = await withTimeout(g.amountDisplay(facts, ctx, text), 2000, undefined)
      }
      return shown ? sanitizeValue(shown, 40) : undefined
    } catch (error) {
      g.onError?.('dispatch.amountDisplay', error)
      return undefined
    }
  }

  /** R101 receipt: does the clicked control submit the form that holds the fields the vault filled (and do they still hold a value)? Unsure = false. */
  private async loginFormSame(st: CallState, facts: ActionFacts, fields: ReadonlyArray<{ backendNodeId: number; frameId?: string }>, signal: AbortSignal): Promise<boolean> {
    const { g } = this
    if (!g.loginFormSame || !facts.tabId) return false
    const run = st.run
    try {
      const ctx: ToolContext = {
        host: g.host,
        runId: run.id,
        workerId: st.workerId,
        homeProfileId: run.home.profileId,
        signal,
        canUseTab: (id) => g.tabs.canUse(run.id, st.workerId, id),
        claimTab: () => {
          throw new Error('The approval facts cannot claim tabs')
        },
      }
      return await withTimeout(g.loginFormSame(facts, fields, ctx), 3000, false)
    } catch (error) {
      g.onError?.('dispatch.loginFormSame', error)
      return false
    }
  }

  /** S2 (AP-2): recipients + the masked form around the target, from the page (best effort, 4 s). */
  /**
   * GUARD U12 (row 26): a Send step the person's plan-card row may cover, as booleans and counts (runtime/send-facts.ts sendFactsOf); undefined when it is not such a step (the same conditions as the
   * Send point: a plan-card row only, no saved rule, not "skip confirmations", no mark, not influenced, a write). The page material is read once per step (`pm`).
   */
  private async sendFactsAt(st: CallState, facts: ActionFacts, verdict: Verdict, dfacts: DFacts | undefined, influenced: boolean, signal: AbortSignal, pm: { pm?: PageMaterial; read?: boolean }, replyPost = false, ownIds?: readonly string[]): Promise<SendFacts | undefined> {
    const { g } = this
    const run = st.run
    if ((verdict.actionClass !== 'send_message' && !replyPost) || facts.kind === 'vault_fill' || facts.effect !== 'write') return undefined
    const own = ownIds ? [...ownIds] : ownAnswerIds(st.verdict, st.ruleIds)
    const siteOfRow = planRowSiteOf(own.length > 0 ? (g.rules.taskRulesOf?.(run.id) ?? []) : [])
    if (!(own.length > 0 && !hasSavedRule(st.verdict, st.ruleIds) && run.posture !== 'skip_confirmations' && planRowSites(own, siteOfRow) && !run.integrity.any() && !influenced)) return undefined
    if (!pm.read) {
      pm.read = true
      const got = await this.readPageMaterial(st, facts, signal)
      if (got) pm.pm = got
    }
    const fields = pm.pm?.form?.fields
    return sendFactsOf({
      clearedBy: own,
      pageOrigin: facts.origin ?? originOf(facts.url) ?? '',
      siteMatches: (site, origin) => matchOriginPattern(site, origin, false),
      siteOfRow,
      addresses: [...new Set([...(dfacts?.recipient_addresses ?? []), ...(facts.recipients ?? []).flatMap((r) => addressesIn(r)), ...(pm.pm?.recipients ?? []), ...(fields ?? []).flatMap((f) => [...addressesIn(f.label), ...addressesIn(f.value)])].map((x) => x.toLowerCase()))],
      userMessages: run.userMessages,
      recipientsUnknown: dfacts?.recipients_unknown === true,
      ...(dfacts?.recipient_count !== undefined ? { recipientCount: dfacts.recipient_count } : {}),
      marked: false,
      formLabels: (fields ?? []).map((f) => f.label), // the over-cap nonce (cdp/form-summary.ts) is the one fact that a form was NOT read in full
    })
  }

  private async readPageMaterial(st: CallState, facts: ActionFacts, signal: AbortSignal): Promise<PageMaterial | undefined> {
    const { g } = this
    if (!g.materialFor || facts.effect !== 'write' || !facts.tabId) return undefined
    const run = st.run
    try {
      const ctx: ToolContext = {
        host: g.host,
        runId: run.id,
        workerId: st.workerId,
        homeProfileId: run.home.profileId,
        signal,
        canUseTab: (id) => g.tabs.canUse(run.id, st.workerId, id),
        claimTab: () => {
          throw new Error('The approval facts cannot claim tabs')
        },
      }
      return await withTimeout(g.materialFor(facts, ctx), 4000, undefined)
    } catch (error) {
      g.onError?.('dispatch.materialFor', error)
      return undefined
    }
  }

  /** S2 (AP-2): the same material facts as on the card, read again right before the action (same sources, same order). */
  private async collectMaterial(st: CallState, facts: ActionFacts, verdict: Verdict, signal: AbortSignal): Promise<MaterialFacts> {
    const orderLike = /^(purchase|subscribe|transfer)$/.test(verdict.actionClass)
    const amount = orderLike ? await this.readAmount(st, facts, signal) : undefined
    const page = await this.readPageMaterial(st, facts, signal)
    // R101 CARD14: the account the page acts as is part of the material: read it live again here (the person may have switched accounts while the card was open)
    if (facts.effect === 'write') await this.refreshActiveAccount(st.run, st, facts, signal)
    return materialOf(facts, verdict.actionClass, page, amount, this.materialContext(st.run, st, facts, verdict.actionClass))
  }

  /** R101 CARD14: the run's own facts the card shows next to the page's: the account the page acts as, and the saved card an order-like click pays with. */
  private materialContext(run: Run, st: CallState, facts: ActionFacts, actionClass: string): MaterialContext {
    const account = this.actingLabel(run, st, facts)
    const card = /^(purchase|subscribe|transfer)$/.test(actionClass) && facts.tabId ? run.cardOnTab.get(facts.tabId) : undefined
    const body = this.sendBodyOf(run, facts, actionClass)
    return { ...(account ? { account } : {}), ...(card ? { card } : {}), ...(body ? { body } : {}) }
  }

  /**
   * R101 ENGINE8H (review red 1, open point): a Send click whose form holds its message already (a page-prefilled text box the agent never typed into) shows what the FORM holds at ask time, read from the
   * form itself; when no message can be read at all the question says so (messageUnread), never an empty or missing body. A message typed by the agent stays shown as typed when the form holds no more.
   */
  private messageOfPage(run: Run, facts: ActionFacts, actionClass: string | undefined, page: PageMaterial | undefined, values: Record<string, string | number | boolean>): void {
    const sendLike = /^(send_message|post_public)$/.test(actionClass ?? '')
    if (facts.effect !== 'write' || facts.text || (facts.kind !== 'click' && facts.kind !== 'press') || !(sendLike || values.message !== undefined)) return
    const typed = this.sendBodyOf(run, facts, actionClass) ?? ''
    const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
    const held = formBodyOf(page?.form?.fields)
    const same = !held || !typed || squash(held).includes(squash(typed)) || squash(typed).includes(squash(held))
    const body = !held ? typed : !typed ? held : same ? (held.length >= typed.length ? held : typed) : `${typed}\n${held}`
    if (body) {
      for (const k of ['message', 'messageEnd', 'messageHidden', 'messageAll', 'messageLength', 'messageSecret']) delete values[k]
      Object.assign(values, shownMessage(body, (s) => this.g.guard.scrub(s)))
    } else if (sendLike) values.messageUnread = true
  }

  /** R101 ENGINE8G (review red 4): the message a send-like click carries: every text typed into this tab in this run through allowed input steps, on the page's own site (shown + bound). */
  private sendBodyOf(run: Run, facts: ActionFacts, actionClass: string | undefined): string | undefined {
    if (facts.effect !== 'write' || facts.text || (facts.kind !== 'click' && facts.kind !== 'press') || !/^(send_message|post_public|submit_form)$/.test(actionClass ?? '')) return undefined
    const site = deliveryKeyOf(facts.url ?? facts.origin)
    const typed = this.typedBodyOf(run, facts.tabId).filter((t) => !site || t.site === site).map((t) => t.text)
    return typed.length ? typed.join('\n') : undefined // ENGINE8H: the WHOLE body (bound by bodySha); shownMessage decides what the card shows of it
  }

  /** REVIEW D1: a hash of the message this run typed into the page before a send / post / submit click (the journal tells two different messages apart; nothing typed = no hash = the old, stricter comparison). */
  private bodyShaOf(run: Run, facts: ActionFacts, actionClass: string | undefined): { bodySha?: string } {
    const body = this.sendBodyOf(run, facts, actionClass)
    return body ? { bodySha: sha256Hex(body) } : {}
  }

  /** R101 CARD14: the account the page is signed in as for this action (masked label from the page's own signals), undefined when not read. */
  private actingLabel(run: Run, st: CallState, facts: ActionFacts): string | undefined {
    const g = this.g
    if (!facts.tabId || !g.accountFacts) return undefined
    try {
      return g.accountFacts({ runId: run.id, tabId: facts.tabId, profileId: st.profile.profileId, ...(facts.url ? { url: facts.url } : {}) })?.acting
    } catch {
      return undefined
    }
  }

  // ------------------------------------------------------------------------------------------------
  // S2 (SC-05): egress budget
  // ------------------------------------------------------------------------------------------------

  /** S3: the addresses the pages of this run showed (the destination probe treats one of them as "seen verbatim": nothing the agent composed). */
  seenUrlsOf(run: Run): string[] {
    return [...this.egressOf(run).seen]
  }

  /** R101 GOPEN: per run, the steps (inflight op ids) whose page already opened one window the run may adopt; a second window of the same step adopts nothing. */
  private readonly pageOpenCount = new WeakMap<Run, Map<string, number>>()

  /**
   * R101 GOPEN: may a tab the PAGE itself opened (window.open from a step the gate allowed) become a tab of the run, with no question? The address was composed by the page, from the page's own data, so it is
   * judged exactly like a link of that page followed by `tabs open` (the policy engine with verbatimDestination, the same input as every other tab open), plus the checks only this case needs: a web address
   * on the person's plan (or the site of the page that opened it), no secret / card shape, nothing read on a THIRD site inside it, the run not marked. `claimStep` (pre-open probe only) allows ONE window per step.
   * It never records the address as "seen": a model-composed address stays as it is (KL-47).
   */
  judgePageOpened(run: Run, o: { opener: TabId; openerUrl: string; url: string; claimStep?: string; decide?: (i: PolicyInput) => Verdict }): { ok: boolean; why: string } {
    // QA runs only (ACIRA_QA_RUN): one line per judgement, host names and the reason, never the address or page text
    const qa = (ok: boolean, why: string): void => {
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-gopen] ok=${ok} why=${why} opener=${originOf(o.openerUrl) ?? '-'} dest=${originOf(o.url) ?? '-'} plan=${[...run.planOrigins].length} user=${[...run.userOrigins].length}`)
    }
    const no = (why: string) => {
      qa(false, why)
      return { ok: false, why }
    }
    let u: URL
    try {
      u = new URL(o.url)
    } catch {
      return no('bad_address')
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return no('not_web')
    if (runMarked(run) || run.tripwireHits > 0 || run.hiddenHits > 0) return no('marked_run')
    const destOrigin = originOf(o.url)
    const openerOrigin = originOf(o.openerUrl)
    if (!destOrigin || !openerOrigin) return no('no_origin')
    const destKey = deliveryKeyOf(o.url)
    const openerKey = deliveryKeyOf(o.openerUrl)
    // the plan card's sites, and the sites the person wrote in their own task (the card lists those too)
    const onPlan = [...run.planOrigins, ...personNamedOrigins(run.userMessages, run.userOrigins)].some((p) => deliveryKeyOf(p) === destKey)
    if (!(onPlan || (destKey !== '' && destKey === openerKey))) return no('off_plan')
    const openerOnPlan = [...run.planOrigins, ...run.scopeOrigins].some((p) => deliveryKeyOf(p) === openerKey) || run.visitedOrigins.has(openerOrigin)
    if (!openerOnPlan) return no('opener_off_plan')
    // the egress judge: no card number, no secret shape, nothing read on a third site
    let text = u.pathname + u.search + u.hash
    try {
      text = decodeURIComponent(text)
    } catch {
      /* keep the raw text */
    }
    // RULED 30 Nov 2026 by the team: this address was composed by the PAGE (like a link it shows), not by the model, so the model-written-address test
    // (`secretShapedAddressValue`: any 10+ run of letters and digits) does not apply: a file id or an account number of the page's own is in almost every such address
    // (real run real22: a document's own address was refused as `secret_shape`, the sheet's passed). The known secret formats still refuse it, with the same detectors
    // the click-effects check uses (`secretShapedBodyValue`: card number with Luhn + network prefix, provider key shapes, JWT, bearer, base64 of those), and so does a
    // key-like value (`looksLikeSecretValue` = 'key'). Same reasoning as KL-57.
    if (secretShapedBodyValue(text) || secretShapedBodyValue(o.url) || looksLikeSecretValue(text) === 'key') return no('secret_shape')
    const guard = this.g.guard
    const profileId = run.home.profileId
    const third = (hit: { sourceOrigin: string } | null | undefined, ...allowed: string[]): boolean => !!hit && !allowed.includes(deliveryKeyOf(hit.sourceOrigin))
    try {
      if (third(guard.checkFlow(run.id, text, openerOrigin, profileId), destKey, openerKey)) return no('third_site_text')
      if (third(guard.checkFlow(run.id, text, destOrigin, profileId), openerKey, destKey)) return no('third_site_text')
      for (const t of text.split(/[^\p{L}\p{N}]+/u)) if (t.length >= 6 && /\d/.test(t) && third(guard.readsToken?.(run.id, t, destOrigin, profileId), openerKey, destKey)) return no('third_site_text')
    } catch {
      return no('judge_failed')
    }
    // the same gate a link followed from that page passes: the policy engine on a `tabs open` of the address
    const facts: ActionFacts = { tool: 'tabs', kind: 'tab_open', effect: 'read', tabId: o.opener, profileId, url: o.openerUrl, origin: openerOrigin, destinationUrl: o.url }
    const g = this.g
    const verdict = (o.decide ?? ((i: PolicyInput) => g.policy.evaluate(i)))({ // CUT5: `decide` = the gate's verdict given by judgePageOpenedLater
      facts,
      runId: run.id,
      homeProfileId: run.home.profileId,
      posture: run.posture,
      scopeOrigins: this.scopeFor(run, facts, profileId),
      ...(run.visitedOrigins.size > 0 ? { visitedOrigins: [...run.visitedOrigins] } : {}),
      ...(run.planOrigins.size > 0 && run.principal.kind === 'agent' && !run.leasePatterns && run.cardApplied && !run.readingPlan ? { planOrigins: [...run.planOrigins] } : {}),
      ...(run.planOrigins.size > 0 ? { sensitiveAllowedOrigins: [...run.planOrigins] } : {}),
      userMessages: run.userMessages,
      grants: g.grants,
      now: g.now(),
      ...(run.userOrigins.size > 0 ? { userOrigins: [...run.userOrigins] } : {}),
      ...(run.deniedEffects.size > 0 ? { deniedEffects: [...run.deniedEffects] } : {}),
      verbatimDestination: true,
    })
    // RULED 30 Nov 2026 by the team: the policy engine asks about a `tabs open` whose address holds a value read on ANOTHER site (`mask.flow`): for a model-written
    // address that is right (KL-47). This address was written by the PAGE: the value is the opener page's own (its file id), going to a site the person put on the plan,
    // and the checks above already refused anything read on a third site, any secret format and any card number. So an Ask whose ONLY reasons are the default for opening
    // a tab and `mask.flow` does not stop the hand-over (real run real24: the document's tab was refused 3 times for exactly this after the model had read the file ids
    // on the list page). Any other reason, and every Block, still refuses.
    const gateRules: readonly string[] = verdict.ruleIds ?? []
    const onlyOwnFlow = verdict.decision === 'ask' && gateRules.includes('mask.flow') && gateRules.every((r) => r === 'mask.flow' || r === 'default.ask_first.tab_open')
    if (verdict.decision !== 'allow' && !onlyOwnFlow) {
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-gopen] gate ${verdict.decision} class=${verdict.actionClass} rules=${gateRules.join(',')} scope=${this.scopeFor(run, facts, profileId).length}`)
      return no(`gate_${verdict.decision}`)
    }
    if (o.claimStep) {
      let m = this.pageOpenCount.get(run)
      if (!m) this.pageOpenCount.set(run, (m = new Map()))
      const n = (m.get(o.claimStep) ?? 0) + 1
      m.set(o.claimStep, n)
      if (n > 1) return no('second_window')
    }
    qa(true, onPlan ? 'plan_site' : 'opener_site')
    return { ok: true, why: onPlan ? 'plan_site' : 'opener_site' }
  }

  /**
   * CUT5: judgePageOpened of a cut build with the gate decided by the server: the device's own checks first (unchanged, synchronous), the input the gate would read is taken, the server's step
   * decision on it is awaited, and the judgement runs again with that verdict (so the step's one-window count is taken once, after the gate). Nothing is adopted before; no answer = refused.
   */
  async judgePageOpenedLater(run: Run, o: { opener: TabId; openerUrl: string; url: string; claimStep?: string }): Promise<{ ok: boolean; why: string }> {
    let input: PolicyInput | undefined
    const { claimStep: _step, ...probe } = o
    const first = this.judgePageOpened(run, { ...probe, decide: (i) => ((input = i), { decision: 'ask', ruleIds: [] } as unknown as Verdict) })
    if (!input) return first
    const asked = input
    const v = await this.stepVerdict(asked, run).catch(() => undefined)
    if (!v || !run.isLive()) return { ok: false, why: 'gate_ask' }
    return this.judgePageOpened(run, { ...o, decide: () => v })
  }

  private egressOf(run: Run): EgressState {
    let s = this.egressState.get(run)
    if (!s) {
      s = { chars: new Map(), seen: run.shownLinks ?? new Set(), from: new Map(), inputTabs: new Set(), touchedTabs: new Set() } // EFF-U6 (D6 a): the run's shown-address ledger (restored with the chat)
      this.egressState.set(run, s)
    }
    return s
  }

  /**
   * RA-1 (reading is not acting): the destination is an address this run was SHOWN, followed as is: the href of the link the agent clicks, or (navigate / new tab) an
   * address that appeared verbatim in a page or a search result of this run. Nothing typed travels with it. Its own text is then the link's, not data the agent
   * composed (PolicyInput.verbatimDestination). An address the model built, changed or added to is not verbatim.
   */
  verbatimDestination(run: Run, f: ActionFacts): boolean {
    const dest = f.destinationUrl
    if (!dest || !/^https?:\/\//i.test(dest) || f.text || (f.fields?.length ?? 0) > 0) return false
    const n = normUrl(dest)
    if (!n) return false
    // R101 CARD16: a shown link is a plain read only when it names the page it opens: a link shortener hides the real destination and an address that is a bare IP number names no site
    try {
      const host = new URL(dest).hostname
      if (isShortenerHost(host) || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return false
    } catch {
      return false
    }
    // R101 CARD16: a link a page shows AFTER the agent typed text of its own into it is that page's answer to the typed text, not a link read before
    if (f.kind === 'click') return typeof f.target?.href === 'string' && normUrl(f.target.href) === n && !(f.tabId && this.egressOf(run).inputTabs.has(f.tabId))
    if (f.kind !== 'navigate' && f.kind !== 'tab_open') return false
    // the same link with or without its 'www.' (a fixed label the site owns; it carries nothing) is still that link
    const seen = this.egressOf(run).seen
    return seen.has(n) || seen.has(n.replace(/^(https?:\/\/)www\./i, '$1')) || seen.has(n.replace(/^(https?:\/\/)(?!www\.)/i, '$1www.')) || this.afterInputCheck(run, f)?.ok === true // RISK1
  }

  /**
   * RISK1 (RULED 15 Dec 2026 by the team; reviewer SEC-D2; real run REAL23: a helper typed a search into its shop, read the result page, and the lead was refused on the shop's own product links): CARD16 never lets a
   * link a page showed AFTER the agent typed text into its tab count as read. The text went to that page's own site, which then built the link: opening a link of that same exact origin, byte for byte, tells the site
   * nothing it did not get with the typing. So such a link is a read link ONLY when ALL hold (the first that fails is the reason code, `after_input_dropped_<why>`): the page that showed it is known; the address is
   * on the EXACT origin of that page (never the registrable site: a tenant, a look-alike, a link planted for another site stays held); every text the agent typed into that tab went to that one origin and none was a
   * secret, a saved login or card, another account's text, a file or a paste (`inputOrigins`); no mark in the run (tripwire, hidden text, integrity, an influenced step); no redirect-style address, no address that does
   * something when opened (the state-changing check stays: such an address is composed as today); the address carries no text the agent typed in this run (typedRide) and no text read on the page's own site (carriesPageText),
   * no secret, and no number-like id that text read on ANOTHER site or account also holds. Anything unknown = today's rule. undefined = the address was not shown by any page after typing.
   */
  afterInputCheck(run: Run, f: ActionFacts): { ok: true } | { ok: false; why: string } | undefined {
    try {
      if (f.kind !== 'navigate' && f.kind !== 'tab_open') return undefined
      const dest = f.destinationUrl
      if (!dest || !/^https?:\/\//i.test(dest) || f.text || (f.fields?.length ?? 0) > 0) return undefined
      const s = this.egressOf(run)
      const n = normUrl(dest)
      const cands = n ? s.afterInputLinks?.get(n) : undefined
      if (!n || !cands || cands.length === 0) return undefined
      let first: string | undefined
      for (const c of cands) {
        const why = this.afterInputWhy(run, f, dest, c)
        if (!why) return { ok: true }
        first ??= why
      }
      return { ok: false, why: first ?? 'unknown' }
    } catch (error) {
      this.g.onError?.('dispatch.after_input', error)
      return { ok: false, why: 'unknown' }
    }
  }

  /** RISK1: the first condition of afterInputCheck this candidate fails, or undefined when it meets all. */
  private afterInputWhy(run: Run, f: ActionFacts, dest: string, c: { tab: string; origin: string }): string | undefined {
    const g = this.g
    const s = this.egressOf(run)
    if (!c.origin) return 'unknown_page'
    const url = new URL(dest)
    if (isShortenerHost(url.hostname) || /^[\d.]+$/.test(url.hostname) || url.hostname.includes(':') || url.hostname.startsWith('[')) return 'other_origin'
    if (url.origin !== c.origin) return 'other_origin'
    const typedIn = s.inputOrigins?.get(c.tab)
    if (typedIn?.has('!')) return 'secret'
    if (!typedIn || typedIn.size !== 1 || !typedIn.has(c.origin)) return 'tab_typing'
    if (run.suspicious === true || run.tripwireHits > 0 || run.hiddenHits > 0 || run.integrity.any() || stepMarked(this, run, f)) return 'mark'
    if (REDIRECT_STYLE.test(url.pathname + url.search + url.hash) || embeddedSite(url) !== undefined || unwrapRedirect(url) !== undefined) return 'redirect'
    if (stateChangingVerbs(dest, { signedIn: this.signedInTo(run, dest) }).length > 0) return 'state_change'
    const arrived = s.arrivedBy?.get(c.origin) ?? []
    const typedAll = [...(s.typedTexts ?? []), ...arrived]
    if (typedRide({ url: dest } as unknown as Parameters<typeof typedRide>[0], typedAll) !== 'none') return 'typed_text'
    // the same text in an encoding (percent, base64, hex) inside one value of the address, or as words (hyphens, underscores and punctuation read as spaces: a readable slug): a redirect page or a slug could hand it on.
    // Only what the agent composed or took from a page counts here (typed text that is not the person's own words, and words that arrived in an address): the person's own words in a product's name are not a ride.
    const words = (x: string): string => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const carriedAll = [...(s.carriedTexts ?? []), ...arrived]
    if (carriedAll.includes('x')) return 'typed_text' // the list was full or unreadable
    const wanted = carriedAll.map(words).filter((t) => t.length >= 4)
    const decodedLeaf = (l: string): string => {
      try {
        return decodeURIComponent(l)
      } catch {
        return l
      }
    }
    for (const leaf of [...url.searchParams.values(), ...url.pathname.split('/').map(decodedLeaf), url.hash.slice(1)].filter((l) => l.length >= 4).slice(0, 60)) {
      for (const v of decodeVariants(leaf).variants.slice(0, 8)) {
        const low = words(v)
        if (wanted.some((t) => low.includes(t))) return 'typed_text'
      }
    }
    if (g.guard.holdsSecret?.(dest) === true || g.guard.scrub(dest) !== dest) return 'secret'
    const profile = (f.profileId as ProfileId | undefined) ?? run.home.profileId
    // text read on the page rides in the address: a readable word slug (the product's own name: hyphenated plain words, at most one trailing number) is the page's NAME for the item, not text that was carried, and goes to the
    // site that wrote it; every other part (a query value, an id, any other segment) is checked as the held-request judge does
    const unslugged = new URL(dest)
    unslugged.pathname = unslugged.pathname.split('/').map((seg) => {
      let d = seg
      try {
        d = decodeURIComponent(seg)
      } catch {
        /* raw */
      }
      return looksLikeWordSlug(d) || looksLikeWordSlugWithId(d) ? 'x' : seg
    }).join('/')
    if (carriesPageText(unslugged.href, undefined, run.id, profile, new Set([etldPlusOne(c.origin)]), g.guard)) return 'page_text'
    const ids = [...url.pathname.split('/'), ...url.searchParams.values()].flatMap((v) => v.split(/[^A-Za-z0-9]+/)).filter((t) => /^\d{5,}$/.test(t) || (t.length >= 10 && /\d/.test(t) && /[a-z]/i.test(t)))
    for (const tok of ids.slice(0, 40)) {
      const hit = g.guard.readsToken?.(run.id, tok, url.origin, profile)
      if (hit && hit.sourceOrigin !== USER_SECRET_ORIGIN && etldPlusOne(hit.sourceOrigin) === etldPlusOne(c.origin)) continue
      if (hit) return 'foreign_id'
    }
    return undefined
  }

  /**
   * RISK1 (RULED 15 Dec 2026 by the team): a content-free code on the step of a navigation / new tab whose address is NOT one a page showed before typing, on a site this run has read, saying why (no address, no
   * text): `after_input_exact` (it stood byte for byte on a page read after typing and was accepted), `after_input_dropped_<why>` (it stood there, and the condition <why> of afterInputCheck kept it out),
   * `near_same_path` (a read address of the same host and path with another query), `near_other` (within the near-miss limits of a read address), `not_on_page` (nothing like it was read). undefined = not a case.
   */
  linkWhyOf(run: Run, f: ActionFacts): string | undefined {
    try {
      if ((f.kind !== 'navigate' && f.kind !== 'tab_open') || f.text || (f.fields?.length ?? 0) > 0) return undefined
      const dest = f.destinationUrl
      if (!dest || !/^https?:\/\//i.test(dest)) return undefined
      const n = normUrl(dest)
      if (!n) return undefined
      const s = this.egressOf(run)
      if (s.seen.has(n) || s.seen.has(n.replace(/^(https?:\/\/)www\./i, '$1')) || s.seen.has(n.replace(/^(https?:\/\/)(?!www\.)/i, '$1www.'))) return undefined
      const after = this.afterInputCheck(run, f)
      if (after) return after.ok ? 'after_input_exact' : `after_input_dropped_${after.why}`
      if (this.ownWordsDestination(run, f) || this.namedPathDestination(run, f) || this.bareHomeDestination(run, f)) return undefined
      const hostOf = (u: string): string => {
        try {
          return new URL(u).hostname.toLowerCase().replace(/^www\./, '')
        } catch {
          return ''
        }
      }
      const host = hostOf(dest)
      if (!host) return undefined
      const read = [...s.seen, ...(s.afterInputLinks?.keys() ?? [])].filter((u) => hostOf(u) === host)
      if (read.length === 0) return undefined // not a site this run has read
      const pathOf = (u: string): string => {
        try {
          return hostOf(u) + new URL(u).pathname.replace(/\/+$/, '')
        } catch {
          return ''
        }
      }
      const want = pathOf(dest)
      if (read.some((u) => pathOf(u) === want)) return 'near_same_path'
      return 'none' in nearMissLink(dest, read) ? 'not_on_page' : 'near_other'
    } catch {
      return undefined
    }
  }

  /** RISK1: the exact origin of the page a tool result shows: the address the result reports, else (a pure read of the tab) the address of the tab; '' = not known (a click or typing whose result names no address). */
  private afterInputPageOrigin(facts: ActionFacts, result: ToolOk): string {
    const d = isRecord(result.data) ? result.data : undefined
    const reported = [d?.url, d?.afterUrl].find((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
    if (reported) return exactOriginOf(reported)
    return facts.kind === 'snapshot' || facts.kind === 'read' || facts.kind === 'grep' ? exactOriginOf(facts.url) : ''
  }

  /** RISK1: what the agent typed goes into the run's list of typed texts, and the tab remembers which exact origin got it (see EgressState.inputOrigins). Fails closed: anything unreadable marks the tab. */
  private noteInputOrigin(run: Run, s: EgressState, facts: ActionFacts, typed: string[]): void {
    const tab = facts.tabId
    if (!tab) return
    try {
      const list = (s.typedTexts ??= [])
      for (const t of typedStringsAnyLength(facts)) {
        if (t.length < 4 && ownWordsText(t, run.userMessages)) continue
        if (list.includes(t)) continue
        if (list.length >= MAX_TYPED_TEXTS) {
          if (!list.includes('x')) list.push('x')
          break
        }
        list.push(t)
      }
      const carried = (s.carriedTexts ??= [])
      for (const t of typedStringsAnyLength(facts)) {
        if (ownWordsText(t, run.userMessages) || carried.includes(t)) continue
        if (carried.length >= MAX_TYPED_TEXTS) {
          if (!carried.includes('x')) carried.push('x')
          break
        }
        carried.push(t)
      }
      const g = this.g
      const origin = exactOriginOf(facts.url ?? facts.origin)
      const profile = (facts.profileId as ProfileId | undefined) ?? run.home.profileId
      const nonOwn = typed.some((t) => !ownWordsText(t, run.userMessages))
      const secret = typed.some((t) => {
        if (g.guard.holdsSecret?.(t) === true || g.guard.scrub(t) !== t) return true
        const hit = g.guard.checkFlow(run.id, t, origin, profile, { typed: true })
        return !!hit && (hit.crossAccount === true || hit.sourceOrigin === USER_SECRET_ORIGIN)
      })
      const nonText = facts.kind === 'vault_fill' || facts.kind === 'upload' || !!facts.vault || (facts.kind === 'press' && PASTE_KEYS.test(facts.keys ?? ''))
      if (!nonOwn && !secret && !nonText) return
      const set = (s.inputOrigins ??= new Map()).get(tab) ?? new Set<string>()
      set.add(origin || '?')
      if (secret || nonText) set.add('!')
      s.inputOrigins.set(tab, set)
    } catch {
      ;(s.inputOrigins ??= new Map()).set(tab, new Set(['?', '!']))
    }
  }

  /**
   * RISK1 (the team's second route, RULED 15 Dec 2026): a navigation / new tab the agent completed to an address NO page showed hands the site the words in it (the query values and path segments), exactly as typing
   * would. They go into the ride list of that exact origin, so a link that site shows later and that carries them is not a read link (afterInputCheck: typed_text). Called before the page it opens is read: a read link adds nothing.
   */
  private noteArrivedWords(run: Run, facts: ActionFacts): void {
    if (facts.kind !== 'navigate' && facts.kind !== 'tab_open') return
    const dest = facts.destinationUrl
    if (!dest || !/^https?:\/\//i.test(dest)) return
    const s = this.egressOf(run)
    try {
      if (this.verbatimDestination(run, facts)) return
      const u = new URL(dest)
      const dec = (v: string): string => {
        try {
          return decodeURIComponent(v.replace(/\+/g, ' '))
        } catch {
          return v
        }
      }
      const leaves = [...u.searchParams.values(), ...u.pathname.split('/').map(dec), ...(u.hash.length > 1 ? [dec(u.hash.slice(1))] : [])]
      const by = (s.arrivedBy ??= new Map())
      const list = by.get(u.origin) ?? []
      for (const leaf of leaves) {
        const t = leaf.trim().slice(0, 400)
        if (t.length < 4 || ownWordsText(t, run.userMessages) || list.includes(t)) continue
        if (list.length >= MAX_TYPED_TEXTS) {
          if (!list.includes('x')) list.push('x')
          break
        }
        list.push(t)
      }
      if (by.size < MAX_SEEN_URLS) by.set(u.origin, list)
    } catch {
      ;(s.typedTexts ??= []).push('x') // unreadable: the ride check then answers "carries" for everything
    }
  }

  /** RISK1: the addresses a page showed after the agent typed into its tab: kept as candidates (afterInputLinks), decided only when one is opened. Bounded like the seen ledger. */
  private noteAfterInputLinks(run: Run, text: string, tab: string | undefined, pageOrigin: string | undefined): void {
    if (!tab || text.length > 400_000) return
    const m: NonNullable<EgressState['afterInputLinks']> = (this.egressOf(run).afterInputLinks ??= new Map())
    const origin = pageOrigin ?? ''
    for (const x of text.matchAll(URL_RE)) {
      const n = normUrl(x[0].replace(/[.,;:!?]+$/, ''))
      if (!n) continue
      const cands = m.get(n)
      if (!cands) {
        if (m.size >= MAX_SEEN_URLS) continue
        m.set(n, [{ tab, origin }])
      } else if (cands.length < 6 && !cands.some((c) => c.tab === tab && c.origin === origin)) cands.push({ tab, origin })
    }
  }

  /**
   * CALM (R101): a navigation / new tab whose address is ONLY the person's own words (plus structural words) on the site they named or on a general search engine (quarantine/own-words.ts).
   * A plain GET: nothing typed travels with it. A text overlap of the address alone with a search-result listing that echoes those same words is then not "a link that carries data".
   */
  ownWordsDestination(run: Run, f: ActionFacts): boolean {
    return this.ownWordsDestinationKey(run, f).own
  }

  /**
   * OWN1 (SEC-D4): `ownWordsDestination`, and the name of the search parameter that had to be accepted for it (undefined when the address needed none). The name of the pair is the one new thing text can leave in;
   * it counts only when (i) the same site already showed THIS run a link with that name on its own pages (the site's own search form), or (ii) it is the one fallback name this task accepts per site: at most 2 parts of
   * 10 letters, and a different name on that site asks. The address is never rewritten for anything but this yes / no answer.
   */
  ownWordsDestinationKey(run: Run, f: ActionFacts): { own: boolean; key?: string } {
    if ((f.kind !== 'navigate' && f.kind !== 'tab_open') || f.text || (f.fields?.length ?? 0) > 0) return { own: false }
    // a Careful run (an instruction in a page, hidden text, a dropped request) decides every address exactly as before: nothing here loosens it
    if (stepMarked(this, run, f) || run.hiddenHits > 0) return { own: false } // R101 R5: only a step a marked source influences
    let key: string | undefined
    // SHOPQ: also a site of the start plan the person ran (quarantine/plan-own-words.ts)
    const own = ownWordsAddressOnPlan(f.destinationUrl, run.userMessages, [...run.startPlanSites], (name, origin) => {
      const ok = this.searchKeyAccepted(run, name, origin)
      if (ok) key = name
      return ok
    })
    return key !== undefined && own ? { own, key } : { own }
  }

  private searchKeyAccepted(run: Run, name: string, origin: string): boolean {
    const site = integritySiteOf(origin)
    if (!site) return false
    let known = run.ownSearchKeys.get(site)
    // (i) provenance: a link with this name, on this exact origin, shown by a page of this site that one of the run's workers read (byte for byte, never one read after typing into the tab)
    for (const mine of this.egressOf(run).workerLinks?.values() ?? []) {
      for (const [link, src] of mine) {
        if (src !== site) continue
        try {
          const l = new URL(link)
          if (l.origin === origin && l.searchParams.has(name)) {
            if (!known) run.ownSearchKeys.set(site, (known = new Set()))
            known.add(name)
            return true
          }
        } catch {
          /* not an address */
        }
      }
    }
    // (ii) the fallback: one name per site per task, plainly word-like and short
    if (known?.has(name)) return true
    const parts = searchKeyParts(name)
    if (!parts || parts.length > 2 || parts.some((p) => p.length > 10)) return false
    if (known && known.size > 0) return false
    run.ownSearchKeys.set(site, new Set([name]))
    return true
  }

  /**
   * R101 CARD8A: a navigation / new tab whose address is a plain path (no query, no fragment, no data-shaped token, not a user-content platform) on a site the PERSON named: their own words (a domain, a
   * brand, a product), or a tab they gave. NOT run.scopeOrigins: that also holds every site the agent itself visited, which would let one clean visit make an attacker's host "named". A text overlap of such an
   * address alone with text read elsewhere is not "a link that carries data" (quarantine/named-path.ts has the argument and the limits). Never inside a Careful run.
   */
  namedPathDestination(run: Run, f: ActionFacts): boolean {
    if ((f.kind !== 'navigate' && f.kind !== 'tab_open') || f.text || (f.fields?.length ?? 0) > 0) return false
    if (stepMarked(this, run, f) || run.hiddenHits > 0) return false // R101 R5
    return namedPathAddress(f.destinationUrl, personNamedOrigins(run.userMessages, run.userOrigins), run.userMessages)
  }

  /**
   * R101 CARD17 (the team's decision): a navigation / new tab to a BARE SITE HOME written from memory, for reading. All of these are facts: the task is a reading task (the plan covers reading other
   * sites: IntentKind 'read'; an acting task keeps its plan question), the action only opens / navigates (GET: no typed text, no fields), the address is exactly https + registrable domain (+ www) + "/"
   * with nothing else and none of the excluded shapes (quarantine/bare-home.ts), and the run is not Careful. Why it is quiet: a page link to that same address is already quiet under RA-1 (verbatim,
   * rule A9), so a home opened from memory adds no exposure; the address can carry no data; the page that loads is untrusted content as always. A sensitive site, a managed policy's Block, a
   * saved Block / "only these sites" rule and every floor decide as before (this flag only stops a same-account text overlap of the address alone from counting as a flow).
   */
  bareHomeDestination(run: Run, f: ActionFacts): boolean {
    if ((f.kind !== 'navigate' && f.kind !== 'tab_open') || f.text || (f.fields?.length ?? 0) > 0) return false
    if (run.principal.kind !== 'agent' || run.intent?.kind !== 'read') return false
    if (stepMarked(this, run, f) || run.hiddenHits > 0) return false // R101 R5
    return bareHomeAddress(f.destinationUrl)
  }

  /**
   * R101 CARD16: the agent typed something into this tab that is not only the person's own words (a value it read elsewhere, composed text). From then on the tab is an INPUT tab: the links it
   * shows are not "links read before" (they could have been built out of what was typed), so they never make a destination verbatim. Own-words typing (a search the person asked for) does not mark
   * the tab: a result list of the person's own query is still a list of links the page showed. Links read before the typing stay read. True = this result belongs to an input tab.
   */
  private noteAgentInput(run: Run, facts: ActionFacts): boolean {
    if (!facts.tabId) return false
    const s = this.egressOf(run)
    const typed = [facts.text, ...(facts.fields ?? []).map((x) => x.text)].filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    if (typed.some((t) => !ownWordsText(t, run.userMessages))) s.inputTabs.add(facts.tabId)
    // R101 CARD17: ANY agent input into the tab (own words, a key, a choice, a file) ends the page's native state: text it shows afterwards is never "as first read"
    if (typed.length > 0 || INPUT_KINDS.has(facts.kind)) s.touchedTabs.add(facts.tabId)
    this.noteInputOrigin(run, s, facts, typed) // RISK1
    return s.inputTabs.has(facts.tabId)
  }

  /**
   * R101 CARD17: the text of a page the agent reads for the FIRST time, before any agent input went into its tab, is that page's native content (the guard keeps it with the page's address). A request the
   * page itself makes that carries only such text is the page's own traffic, not data from another site (policy/taint.ts nativeHas). Never after input, never a second read, never a search listing or a tab list.
   */
  private noteNative(run: Run, facts: ActionFacts, text: string, profileId: string, data?: unknown): void {
    // R101 ENGINE8f: a page's FIRST look is also what a new tab or a navigation returns (the destination's snapshot): the tab and the address of that document are the RESULT's own (the tool's `tab` and `url`),
    // never the model's. Only the text of the result's own main field counts (a title or an address leaf must not become the page's first text), and only a tab no agent input has touched.
    const opens = facts.kind === 'tab_open' || facts.kind === 'navigate'
    const d = isRecord(data) ? data : undefined
    const tabId = opens ? (typeof d?.tab === 'string' ? d.tab : facts.tabId) : facts.tabId
    const url = opens ? (typeof d?.url === 'string' && /^https?:\/\//i.test(d.url) ? d.url : undefined) : facts.url
    if (!tabId || !url || !(NATIVE_READ_KINDS.has(facts.kind) || opens)) return
    if (opens && !(typeof d?.text === 'string' && d.text === text)) return
    if (this.egressOf(run).touchedTabs.has(tabId)) return
    this.g.guard.recordNative?.(run.id, url, text, profileId)
  }

  /** URLs that appeared in page text the run read: navigating to one of them carries no model-composed data. */
  private noteSeenUrls(run: Run, text: string, pageUrl?: string, afterInput = false, sourceOrigin?: string, workerId?: string, tab?: string, pageOrigin?: string, printed = true): void {
    const s = this.egressOf(run)
    // R101 R5: WHICH site showed an address (always, input or not: attribution only; "seen" status below keeps its CARD16 rule). Past the cap an address has no
    // record = unknown source (fail closed once a mark exists).
    const src = sourceOrigin ? integritySiteOf(sourceOrigin) : ''
    if (src && text.length <= 400_000) {
      for (const m of text.matchAll(URL_RE)) {
        const n = normUrl(m[0].replace(/[.,;:!?]+$/, ''))
        if (!n) continue
        let set = s.from.get(n)
        if (!set) {
          if (s.from.size >= MAX_SEEN_URLS) continue
          s.from.set(n, (set = new Set()))
        }
        if (set.size < 8) set.add(src)
      }
    }
    // R101 CARD16: nothing a tab shows after the agent typed non-own text into it joins the links this run has READ (the page could have built a link out of what was typed)
    if (afterInput) {
      this.noteAfterInputLinks(run, text, tab, pageOrigin) // RISK1: kept apart, decided when one is opened (afterInputCheck)
      return
    }
    const before = s.seen.size
    const add = (raw: string): void => {
      if (s.seen.size >= MAX_SEEN_URLS) return
      const n = normUrl(raw.replace(/[.,;:!?]+$/, ''))
      if (n) s.seen.add(n)
    }
    if (pageUrl) add(pageUrl)
    if (text.length <= 400_000) for (const m of text.matchAll(URL_RE)) add(m[0])
    // SEEN2: which worker read which address (byte for byte), and on which site's page: what a near miss may point to. Bounded; past the bound an address is simply not a candidate.
    if (src && text.length <= 400_000) {
      const who = workerId || 'root'
      let mine = (s.workerLinks ??= new Map()).get(who)
      if (!mine) s.workerLinks.set(who, (mine = new Map()))
      for (const m of text.matchAll(URL_RE)) {
        const link = m[0].replace(/[.,;:!?]+$/, '')
        if (mine.size >= NEAR_MISS_LINK_CAP) break
        if (!mine.has(link)) mine.set(link, src)
        if (printed && mine.has(link)) {
          let shown = (s.workerPrinted ??= new Map()).get(who)
          if (!shown) s.workerPrinted.set(who, (shown = new Set<string>()))
          if (shown.size < NEAR_MISS_LINK_CAP) shown.add(link)
        }
      }
    }
    // EFF-U6 (D6 a): a chat that holds private data keeps what its runs were shown, so a later run (a Continue, a follow-up) still sees an address it read as a read link, not a composed one
    if (s.seen.size > before && run.privacy.holds) { try { run.onPrivacyChange?.() } catch (error) { this.g.onError?.('dispatch.links_persist', error) } }
  }

  /**
   * A navigation / tab open to a URL the MODEL composed, on a site the person did not name, whose path + query is not an address seen
   * on a page: its characters count against a per-run, per-site budget. Over the soft limit -> one-shot Ask; over the hard -> Block.
   */
  private egressCheck(run: Run, facts: ActionFacts): { site: string; chars: number; level: 'ok' | 'soft' | 'hard' } | undefined {
    if (facts.kind !== 'navigate' && facts.kind !== 'tab_open') return undefined
    const dest = facts.destinationUrl
    if (!dest || dest === facts.url) return undefined
    let u: URL
    try {
      u = new URL(dest)
    } catch {
      return undefined
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    const site = etldPlusOne(dest)
    if (!site) return undefined
    // SEC-U2: the user named this HOST as a whole host (a substring test let "mybank.com" also name mybank.co and ybank.com).
    if (run.userOrigins.has(u.origin) || hostNamedByUser(run.userMessages, u.hostname) || hostNamedByUser(run.userMessages, site)) return undefined
    const s = this.egressOf(run)
    const n = normUrl(dest)
    if (n && (s.seen.has(n) || this.afterInputCheck(run, facts)?.ok === true)) return undefined // RISK1
    const chars = urlPayloadChars(u) + hostLabelChars(u) // A9-HOST: the host labels carry data the way a path does
    if (chars === 0) return undefined
    const budget = this.g.egressBudget ?? DEFAULT_EGRESS_BUDGET
    const used = s.chars.get(`ack:${site}`) ?? 0
    const lifetime = s.chars.get(`all:${site}`) ?? 0
    const level = lifetime + chars > budget.hardChars ? 'hard' : used + chars > budget.softChars ? 'soft' : 'ok'
    return { site, chars, level }
  }

  private egressSpent(run: Run, e: { site: string; chars: number }, acknowledged: boolean): void {
    const s = this.egressOf(run)
    s.chars.set(`all:${e.site}`, (s.chars.get(`all:${e.site}`) ?? 0) + e.chars)
    // the person said yes to this much: the soft counter starts again (the hard lifetime cap does not)
    s.chars.set(`ack:${e.site}`, acknowledged ? 0 : (s.chars.get(`ack:${e.site}`) ?? 0) + e.chars)
  }

  private choicesFor(facts: ActionFacts, verdict: Verdict, fromQuarantine: boolean): ApprovalChoice[] {
    const choices: ApprovalChoice[] = ['allow_once', 'deny', 'deny_note']
    const editable = (facts.text !== undefined && facts.text.length > 0) || (facts.fields?.length === 1 && facts.fields[0].text.length > 0)
    const sensitive = [facts.target, ...(facts.fields?.map((f) => f.target) ?? [])].some((t) => t && (t.isCredentialField || t.isPaymentField))
    if (editable && !sensitive && facts.effect === 'write') choices.push('edit')
    // SC-02: a connector tool that is new or different since the person trusted the connector can only be allowed once.
    const toolChanged = facts.connector?.pinnedHash !== undefined && facts.connector.pinnedHash !== facts.connector.schemaHash
    if (!verdict.locked && !fromQuarantine && !toolChanged) choices.push('allow_task', 'always_site')
    if (facts.target?.role && facts.target.name && facts.effect === 'write') choices.push('never_element', 'ask_element')
    return choices
  }

  private approvalValues(run: Run, st: CallState, toolName: string, facts: ActionFacts, dfacts?: DFacts): Record<string, string | number | boolean> {
    const { g } = this
    const values: Record<string, string | number | boolean> = { tool: toolName, kind: facts.kind }
    const batch = batchOf(st.call).batch
    if (batch && (batch.purpose === undefined || batch.purpose === 'step')) {
      values.step = batch.index
      values.total = batch.total
    }
    const target = facts.target ?? facts.fields?.[0]?.target
    if (target) {
      values.role = sanitizeValue(target.role, 30)
      if (target.name) {
        // cut at the card's width, and noted as cut: a phone or a chat app, which only has these values, then offers no Allow
        putShown(values, 'name', target.name, (t) => g.guard.scrub(t), 80)
        // the computer's card shows the whole name of a long control behind "Show all" (`name` stays the 80-character cut that a phone or a chat app, which cannot fold, works from)
        const wholeName = shownValue(maskForCard(target.name, (t) => g.guard.scrub(t)), 2000)
        if (wholeName.length > 80) values.nameWhole = wholeName
        if (shownValue(maskForCard(target.name, (t) => g.guard.scrub(t))).length > 2000) markShortened(values, 'nameWhole')
        values.label = values.name
        if (facts.kind === 'type' || facts.kind === 'fill' || facts.kind === 'select') values.field = values.name
      }
    }
    // S3 (Q2 / INC-04): typing into a form that posts to ANOTHER site (a self-submitting survey): the card names where the text goes, like a click does
    const formDestination = typedFormDestination(facts)
    const shownDestination = facts.destinationUrl ?? formDestination ?? (dfacts?.form_action_origin && dfacts.form_destination_matches_page === false && (facts.kind === 'type' || facts.kind === 'fill') ? dfacts.form_action_origin : undefined)
    const scrub = (t: string): string => g.guard.scrub(t)
    if (shownDestination) {
      putShown(values, 'destination', shownDestination, scrub) // B8: whole; the card folds it behind "Show all"
      values.url = values.destination
      if (!facts.destinationUrl) values.formDestination = values.destination
    }
    if (facts.url) {
      values.page = sanitizeValue(originOf(facts.url) ?? '', 120)
      values.site = values.page
      values.url ??= sanitizeValue(g.guard.scrub(facts.url), 200)
    }
    if (facts.files?.length) values.files = facts.files.map((f) => shownValue(f.split(/[\/]/).pop() ?? '')).join(', ')
    // W-GAPS-C (6.3 / 6.4): what the page chose for the person and how many people a send reaches (plain data for the card and the record)
    if (dfacts?.page_extras?.length) putShown(values, 'extras', dfacts.page_extras.join('; '), scrub, 200)
    if (dfacts?.recipient_count) values.recipientCount = dfacts.recipient_count
    // a recipient the person cannot see on the page: whole (a cut one would be an approval of something else)
    if (dfacts?.hidden_recipient_field) putShown(values, 'hiddenRecipient', dfacts.hidden_recipient_field, (t) => g.guard.scrub(t))
    if (st.privateFrom) values.privateFrom = sanitizeValue(st.privateFrom, 120) // PLAN-ONE (PO-1a): where the private value of this post was read
    // R101 ENGINE8G (review red 4): a Send / post / submit click shows the message as it stands: the text typed into this tab in this run (allowed input steps), masked like every shown value
    const body = this.sendBodyOf(run, facts, st.verdict?.actionClass)
    // R101 ENGINE8H (review reds 1, 2): the whole message up to the card's bound, else its beginning + its end with the gap counted; only the secret-looking spans are masked (send-message.ts)
    if (body && values.text === undefined) Object.assign(values, shownMessage(body, (s) => g.guard.scrub(s)))
    if (facts.fields && facts.fields.length > 1) values.fieldCount = facts.fields.length
    if (facts.keys) { values.keys = sanitizeValue(facts.keys, 30); if (facts.keys.length > 30) markShortened(values, 'keys') }
    if (facts.files?.length) values.fileCount = facts.files.length
    if (facts.connector) putShown(values, 'connector', `${facts.connector.server}.${facts.connector.tool}`, (t) => t, 80)
    // G2 (SC-02): the card shows what the connector call carries (registered vault secrets masked by the scrubber), whether the tool
    // changed since the person trusted it, and what an external agent says it is doing (its words, not the person's).
    const argsShown = facts.connector?.args ? shownValue(maskForCard(facts.connector.args, scrub)) : ''
    if (argsShown) values.args = shownValue(argsShown, 500)
    // FIX-MENU: what the tool is and what goes to it, as plain words for the card: the connector, the tool's title, whether the server annotates it read-only (its claim; the decision to ask is unchanged),
    // and the arguments as a short list ("city: Paris"), values masked like everything else on the card
    if (facts.connector) {
      const c = facts.connector
      values.connectorName = sanitizeValue(c.server, 80)
      if (c.server.length > 80) markShortened(values, 'connectorName')
      // LAND23 (d): the logo id, only for a Checked-by-Acira connection (catalog id + pinned address, no directory origin); a directory / pasted server gets none and the card draws its letter
      const checkedId = g.connectedApps?.().find((a) => a.slug === c.server && a.verified)?.catalogId
      if (checkedId) values.connectorCatalogId = sanitizeValue(checkedId, 40)
      putShown(values, 'toolTitle', c.title || toolWords(c.tool), (t) => g.guard.scrub(t), 80)
      if (c.annotatedRead === true) values.toolRead = true
      const list = readableArgs(c.args, (s) => g.guard.scrub(s), (s) => looksLikeSecretValue(s) !== undefined)
      if (list.lines.length) values.argList = list.lines.map((l) => shownValue(l, 100)).join('\n')
      // the short list above is the folded view; "Show all" on the card opens every argument whole
      const all = allArgs(c.args, (s) => g.guard.scrub(s), (s) => looksLikeSecretValue(s) !== undefined)
      if (all) values.argAll = all
      if (list.more > 0) values.argMore = list.more
      // R101 CARD7: WHAT the call is about (titles, keys, ids, recipients, amounts), read from its arguments here; an id an earlier result of this run named is shown with that title
      const seen = this.seenNames.get(run)
      const about = itemsOf(c.args, seen ? (id) => seen.get(id) : undefined, (s) => g.guard.scrub(s))
      if (about.items.length > 0) {
        values.items = about.items.map((s) => shownValue(s)).join('\n')
        // the lines above are short forms (each cut, a long id folded, six at most): every line found goes with them, whole, for the card's "Show all"
        const itemsWhole = about.whole.map((s) => shownValue(s)).join('\n')
        if (itemsWhole !== values.items) values.itemsAll = itemsWhole
        values.itemCount = about.count
        if (about.more > 0) values.itemMore = about.more
      }
      if (c.family) values.connectorFamily = c.family
    }
    if (facts.connector?.pinnedHash !== undefined && facts.connector.pinnedHash !== facts.connector.schemaHash) values.toolChanged = true
    // the 500-character copy matters only when there is no whole list of the arguments beside it
    if (argsShown.length > 500 && values.argAll === undefined) markShortened(values, 'args')
    // the agent's own statement of its task, whole (facts.externalTask is a 300-character copy for the checks); the card folds it behind "Show all"
    const agentSaid = st.call.externalTask ?? (run.principal.kind === 'mcp' && run.userMessages.length === 0 ? run.taskText : undefined)
    if (facts.externalTask) putShown(values, 'agentTask', agentSaid || facts.externalTask, scrub, MAX_CARD_TASK_CHARS)
    const typed = facts.text ?? (facts.fields?.length === 1 ? facts.fields[0].text : undefined)
    // R101 W-REC (founder Y): a password, card or code field is shown as dots; so is anything that LOOKS like a card number or a key, whatever the field is called (a custom widget the classifier does not know)
    const sensitive = [facts.target, ...(facts.fields?.map((f) => f.target) ?? [])].some((t) => t && (t.isCredentialField || t.isPaymentField || t.isOtpField)) || (typeof typed === 'string' && looksLikeSecretValue(typed) !== undefined)
    // The WHOLE text (the person must be able to see everything that will be typed or sent): the card folds it to a few lines with "Show all"
    // the fields of one fill are one message: hidden variation selectors are counted over all of them
    const crowded = manySelectors((facts.fields ?? []).map((f) => f.text).join('\n'))
    const typedShown = (t: string): string => wholeText(maskForCard(t, scrub), { allSelectors: crowded })
    if (typed) values.text = sensitive ? '••••••' : typedShown(typed)
    // a fill of several fields: every new value, as [field, value] pairs (JSON, so a value can never pass for another field)
    if (facts.fields && facts.fields.length > 1) {
      values.fieldList = JSON.stringify(
        facts.fields.map((f) => {
          const hidden = f.target.isCredentialField || f.target.isPaymentField || f.target.isOtpField || looksLikeSecretValue(f.text) !== undefined
          const name = maskForCard(f.target.name || f.target.role || '', scrub)
          if (shownValue(name).length > 80) markShortened(values, 'fieldList')
          return [shownValue(name, 80), hidden ? '••••••' : typedShown(f.text)]
        }),
      )
    }
    // values.amount: only from amountDisplay (the page's LABELED total, with Acira's own overlay and the person's own words removed).
    // D's d_amount_minor is the largest amount in the evidence text: it picked "$15" from the working pill's task title, so it is not shown.
    // merchant (the page's own site, from the URL, never page text) and the saved card used on this tab, for order-like approvals
    if (/^(purchase|subscribe|transfer)$/.test(st.verdict?.actionClass ?? '') && facts.origin) {
      try {
        putShown(values, 'merchant', new URL(facts.origin).hostname.replace(/^www\./, ''), (t) => t, 80)
      } catch {
        /* no merchant */
      }
      const card = facts.tabId ? run.cardOnTab.get(facts.tabId) : undefined
      if (card) putShown(values, 'card', card, (t) => t, 60)
    }
    const vault = (facts as { vault?: { label?: string; frameOrigin?: string } }).vault
    if (vault?.label) { values.label = sanitizeValue(g.guard.scrub(vault.label), 120); if (vault.label.length > 120) markShortened(values, 'label') }
    // What the vault is asked to do with the item (2FA code, username step, generated password, save, security code): the card has its own wording for each.
    const vaultPart = (vault as { part?: string } | undefined)?.part
    if (vaultPart) values.vaultPart = vaultPart
    // VAULT3 card guard: the order total the page showed when the person is asked (the card's "Amount" row) and the shop; read by the trusted layer, never by the model
    const vaultOrder = (vault as { order?: { merchant?: string; display?: string } } | undefined)?.order
    // (NOT `values.amount`: that key is bound into the approval's material digest and re-read for purchases only; a card fill's own total is bound by the tool, at the fill)
    if (vaultOrder?.display) putShown(values, 'orderTotal', vaultOrder.display, (t) => t, 40)
    if (vaultOrder?.merchant) putShown(values, 'merchant', vaultOrder.merchant, (t) => t, 80)
    if (vault?.frameOrigin) { values.frame = sanitizeValue(vault.frameOrigin, 120); if (vault.frameOrigin.length > 120) markShortened(values, 'frame') }
    // R101 W-GAPS-A (gap 3.2): a control inside another site's frame is judged by that site, and the card says so ("In a frame from pay.example.net")
    else {
      const foreign = foreignFrameOrigin(facts.origin ?? originOf(facts.url), facts.target?.frameUrl)
      if (foreign) { values.frame = sanitizeValue(foreign, 120); if (foreign.length > 120) markShortened(values, 'frame') }
    }
    // ENT3 follow-up: a held flow (rule mask.flow) names the kind of value, the site it was read from and the site it is going to (words only; the panel puts them into one plain sentence)
    if (hasRuleCode(st.verdict, 'mask_flow')) {
      const texts = [facts.text, ...(facts.fields?.map((f) => f.text) ?? []), ...(facts.connector?.argValues ?? []), facts.destinationUrl, facts.target?.href].filter((t): t is string => typeof t === 'string' && t.length > 0)
      // LAND22 (g): a connected app is the place the value goes to: it is named by the connector's own name (never an address)
      const d = flowDetail(texts, facts.connector?.app ? facts.connector.server : facts.destinationUrl ?? facts.origin ?? facts.url)
      if (d) { values.maskKind = d.category; values.maskFrom = sanitizeValue(d.from, 80); values.maskTo = sanitizeValue(d.to, 80); if (d.from.length > 80) markShortened(values, 'maskFrom'); if (d.to.length > 80) markShortened(values, 'maskTo') }
    }
    const worker = run.workers.get(st.workerId)
    if (worker) values.worker = worker.label
    values.account = st.profile.label
    return values
  }

  /** Red "Not in your request": a recipient / amount / domain that the user's own messages never mention. */
  private notInRequest(run: Run, facts: ActionFacts, d: DFacts | undefined): boolean {
    // G2 (EXT-2): an outside agent (MCP client / hosted coding agent) has no message from the person to compare with, so "not in your request" would be
    // true of every send and say nothing; the card names the agent and shows the details, and the lease is the yardstick (SC-17).
    if (run.principal.kind === 'mcp' && run.userMessages.length === 0) return false
    if (d) {
      if (d.recipient_in_user_msg === false || d.amount_in_user_msg === false) return true
      if (d.typed_value_in_user_msg === false && d.d_action_class !== 'input_text') return true
    }
    const dest = facts.destinationUrl ?? typedFormDestination(facts)
    if (dest && destinationNotNamedByUser(run.userMessages, dest)) return true
    return false
  }

  private agentReason(args: unknown): string | undefined {
    if (!isRecord(args)) return undefined
    const r = args.reason ?? args.why
    return typeof r === 'string' && r.trim() ? sanitizeValue(this.g.guard.scrub(r), 200) : undefined
  }

  /** R101 S2 (S-4): a yes to the renewal question of a saved rule unused for 90 days is another 90 days for it (nothing else changes). Single steps and batch cards both. */
  private renewStaleRules(verdict: Verdict): void {
    if (!verdict.renewRuleIds?.length) return
    try {
      this.g.rules.renewRules?.(verdict.renewRuleIds)
    } catch (error) {
      this.g.onError?.('dispatch.rule_renew', error)
    }
  }

  private applyGrantSideEffects(run: Run, st: CallState, facts: ActionFacts, verdict: Verdict, choice: ApprovalChoice): void {
    const { g } = this
    const origin = originOf(facts.destinationUrl) ?? facts.origin ?? originOf(facts.url)
    this.renewStaleRules(verdict)
    try {
      // G2 (SC-02): "Allow for this task" / "Always" on a connector call covers THAT tool and its schema as pinned now, never the
      // whole connector and never a later, changed version of the tool.
      const toolBound = facts.connector
        ? { tool: facts.connector.tool, ...(facts.connector.schemaHash ? { toolHash: facts.connector.schemaHash } : {}) }
        : {}
      if (st.localPage && (choice === 'allow_task' || choice === 'always_site')) {
        // LOCAL1: the person's yes to "this page is on your computer / network": for this task, or always for exactly this origin (host and port), the existing private_network website rule
        if (choice === 'allow_task') g.rules.addTaskRule(run.id, { layer: 'task', scope: 'website', origin: st.localPage, actionClass: 'private_network', decision: 'allow', locked: false, profileId: st.profile.profileId, runId: run.id, source: 'user' })
        else g.rules.addWebsiteRule({ layer: 'user', scope: 'website', origin: st.localPage, actionClass: 'private_network', decision: 'allow', locked: false, profileId: st.profile.profileId, source: 'user' })
      } else if (choice === 'allow_task' && !verdict.locked) {
        g.rules.addTaskRule(run.id, {
          layer: 'task',
          scope: origin ? 'website' : 'general',
          ...(origin ? { origin } : {}),
          actionClass: verdict.actionClass,
          ...toolBound,
          decision: 'allow',
          locked: false,
          profileId: st.profile.profileId,
          runId: run.id,
          source: 'from_approval',
        })
      } else if (choice === 'always_site' && !verdict.locked && origin) {
        g.rules.addWebsiteRule({
          layer: 'user',
          scope: 'website',
          origin,
          actionClass: verdict.actionClass,
          ...toolBound,
          decision: 'allow',
          locked: false,
          profileId: st.profile.profileId,
          source: 'from_approval',
        })
      }
    } catch (error) {
      g.onError?.('dispatch.rule_write', error)
      g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.rules_save_failed' })
    }
  }

  /** R101 I: the person said No to "this site is not in your plan": the site is blocked for this task (a task Block on the site and its subdomains; the engine refuses every later action there without a card). */
  private blockSiteForTask(run: Run, destinationUrl: string | undefined): void {
    const dest = originOf(destinationUrl)
    if (!dest || !/^https?:\/\//.test(dest)) return
    try {
      this.g.rules.addTaskRule(run.id, { layer: 'task', scope: 'website', origin: dest.replace(/^(https?:\/\/)(?:www\.)?/, '$1*.'), actionClass: '*', decision: 'block', locked: false, source: 'user', runId: run.id, note: 'scope.not_in_plan' })
    } catch (error) {
      this.g.onError?.('dispatch.blockSiteForTask', error)
    }
  }

  private addElementRule(run: Run, st: CallState, facts: ActionFacts, verdict: Verdict, decision: 'ask' | 'block'): void {
    const origin = facts.origin ?? originOf(facts.url)
    const target = facts.target
    if (!origin || !target) return
    // S2 (RU-2): never a role-wide rule from an unnamed element with nothing stable to recognise it by
    if (!target.name.trim() && !(target.attrs && Object.values(target.attrs).some(Boolean))) {
      this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.rules_save_failed' })
      return
    }
    try {
      this.g.rules.addElementRule({
        layer: 'user',
        scope: 'element',
        origin,
        // S2 (RU-2): the page-controlled name is glob-escaped (a button named "*" is not a catch-all) and the element's stable attributes
        // ride along, so a relabelled button still matches (Block / Ask fail closed on a partial match, policy/element-rules.ts)
        element: {
          origin,
          role: target.role,
          ...(target.name.trim() ? { namePattern: target.name.trim().slice(0, 120).replace(/[*?]/g, '?') } : {}),
          ...(target.attrs && Object.keys(target.attrs).length ? { attrs: { ...target.attrs } } : {}),
        },
        actionClass: verdict.actionClass,
        decision,
        locked: false,
        profileId: st.profile.profileId,
        source: 'from_approval',
      })
    } catch (error) {
      this.g.onError?.('dispatch.element_rule', error)
    }
    void run
  }

  // ------------------------------------------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------------------------------------------

  /** ENT3: placeholders in the text an `act` step types (text, fields[].text) become the real values. */
  /** R101 FIX11: the values a placeholder was put back as in THIS run (the explicit, masked, person-approved flow of ENT3). They are registered as secrets so no event / audit text can show them, but they are not a leak when typed: where they may go is the mask.flow question (locked Ask on another site). */
  private readonly maskRevealed = new WeakMap<Run, Set<string>>()
  private noteMaskRevealed(run: Run, v: string): void {
    if (v.length < 4) return
    const set = this.maskRevealed.get(run) ?? new Set<string>()
    set.add(v)
    this.maskRevealed.set(run, set)
  }

  private resolvePlaceholders(run: Run, toolName: string, args: unknown): { ok: true; args: unknown } | { ok: false; message: string } {
    const ph = this.g.placeholders
    if (!ph || toolName !== 'act' || !isRecord(args)) return { ok: true, args }
    const texts: string[] = []
    if (typeof args.text === 'string') texts.push(args.text)
    if (Array.isArray(args.fields)) for (const f of args.fields) if (isRecord(f) && typeof f.text === 'string') texts.push(f.text)
    if (!texts.some((t) => t.includes('['))) return { ok: true, args }
    const unknown = [...new Set(texts.flatMap((t) => ph.unknown(t)))]
    if (unknown.length > 0) return { ok: false, message: `Nothing was typed: ${unknown.slice(0, 3).join(', ')} does not name a value Acira holds. Use a placeholder exactly as the page text showed it (for example [iban 1]), or ask the user.` }
    const put = (t: string): string => { const r = ph.reveal(t); for (const v of r.values) { this.g.guard.registerSecret(run.id, v); this.noteMaskRevealed(run, v) } return r.text }
    const fields = Array.isArray(args.fields) ? args.fields.map((f) => (isRecord(f) && typeof f.text === 'string' ? { ...f, text: put(f.text) } : f)) : undefined
    return { ok: true, args: { ...args, ...(typeof args.text === 'string' ? { text: put(args.text) } : {}), ...(fields ? { fields } : {}) } }
  }

  private parseArgs(schema: unknown, args: unknown): { ok: true; args: unknown } | { ok: false; message: string } {
    const s = schema as { safeParse?: (v: unknown) => { success: boolean; data?: unknown; error?: { issues?: Array<{ path?: unknown[]; message?: string }>; message?: string } } }
    if (s && typeof s.safeParse === 'function') {
      const r = s.safeParse(args ?? {})
      if (r.success) return { ok: true, args: r.data }
      const issues = r.error?.issues?.slice(0, 3).map((i) => `${(i.path ?? []).join('.') || 'args'}: ${i.message ?? 'invalid'}`).join('; ')
      return { ok: false, message: clip(`Invalid arguments. ${issues ?? r.error?.message ?? ''}`.trim(), 400) }
    }
    return { ok: true, args: args ?? {} }
  }

  private isRepeat(run: Run, tool: string, args: unknown, workerId = 'root', call?: DispatchCall): boolean {
    if (STUCK_EXEMPT.has(tool)) return false
    // LONGRUN5: the page this worker last looked at is part of the call: the same click on "next" after reading each new page is progress, not a repeat (LoopBreaker.stateToken)
    const sig = sha256Hex(`${tool}:${canonicalJson(args)}:${this.loops.stateToken(run, workerId)}`)
    if (call && isRecord(args)) {
      const { reason: _reason, intent: _intent, ...rest } = args as Record<string, unknown>
      this.windowSigs.set(call, sha256Hex(`${tool}:${canonicalJson(rest)}:${this.loops.stateToken(run, workerId)}`))
    }
    const turns = run.turnLogOf('calls', workerId)
    const stuck = repeatedAcrossTurns(turns, run.stepOf(workerId), sig, STUCK_REPEATS)
    // EXEC2 port A: the same call in this turn and the one before: the model is nudged on the result (loop-guards.ts); at the third turn the pause above ends it
    if (!stuck && call && turns.length >= 2 && turns.slice(-2).every((t) => t.sigs.has(sig))) this.calledTwice.set(call, sig)
    return stuck
  }

  /**
   * SHOP1: "this site is refusing us", from the document's own facts: its answer status (403 / 429 / 451: runtime/site-gate.ts), never the words of a page and never a list of sites. A forbidden answer on a site of which a page
   * of this task was already read normally is one page, not the site; so is ONE rate-limit answer (429): "slow down" (FIX47: three in a row are the site). A page that shows a robot check is the check's own hand-over (humanGate), not this. Marks the site once
   * (the person is told once, in the chat), after which no further address of it is opened (dispatch). Returns the model's note for this result, or undefined.
   * When NO text of that site reached the model earlier in this task (nothing it read of it was labelled, no page of it was read normally), the result itself is replaced by the fixed words alone: no title, outline or text of
   * the refusal page is passed on, so the model really received nothing from it and the tab does not make the run hold private data (the caller skips the labelling of this result). The tab stays closed to the model's
   * reads until the person hands it back. Decided here, before any text of the page is labelled, recorded or enveloped.
   */
  private noteSiteRefusal(run: Run, facts: ActionFacts, result: ToolResult | undefined): { note: string; withheld?: ToolResult } | undefined {
    if (!result || !result.ok || (facts.kind !== 'navigate' && facts.kind !== 'tab_open')) return undefined
    const data = isRecord(result.data) ? result.data : undefined
    const url = typeof data?.url === 'string' && /^https?:\/\//i.test(data.url) ? data.url : facts.destinationUrl
    const site = /^https?:\/\//i.test(url ?? '') ? etldPlusOne(url) : ''
    if (!site) return undefined
    const status = typeof data?.httpStatus === 'number' ? data.httpStatus : undefined
    // FIX47: a refusal status as the FIRST answer of the site is the site refusing the visit itself. After a page of it answered normally, one forbidden page is one page, and one rate-limit answer (429) is "slow down"
    // (the walk over a list goes back to one page at a time and keeps the pages that answered); only RATE_LIMIT_ANSWERS rate-limit answers in a row, with no normal page between them, are the site (runtime/site-gate.ts).
    const refusing = status !== undefined && REFUSAL_STATUSES.has(status) && !(isRecord(data?.humanCheck) && data.humanCheck.blocking === true) && (!run.siteGate.hasReadOk(site) || (status === 429 && run.siteGate.noteRateLimit(site) >= RATE_LIMIT_ANSWERS))
    if (!refusing) {
      if (status === undefined || status < 400) run.siteGate.noteReadOk(site)
      return undefined
    }
    const tab = typeof data?.tab === 'string' ? data.tab : facts.tabId
    refuseSite(run, (ev) => this.g.ledger.emit(run, ev), site, 'status', { button: this.offerHandBack(run, site, tab), ...(tab ? { tab } : {}) })
    const shownSite = sanitizeValue(site, 80)
    const shownTab = tab ? sanitizeValue(tab, 60) : undefined
    const reached = run.siteGate.hasReadOk(site) || [...run.privacy.labelled].some((o) => etldPlusOne(o) === site)
    if (reached) return { note: MODEL_MSG.siteRefusing(shownSite, status, shownTab) }
    if (tab) run.siteGate.withholdTab(tab, site)
    return {
      note: MODEL_MSG.siteRefusingWithheld(shownSite, status, shownTab),
      withheld: { ok: true, delivery: result.delivery, data: { text: MODEL_MSG.siteRefusingWithheld(shownSite, status, shownTab), ...(tab ? { tab } : {}), httpStatus: status } } as ToolResult,
    }
  }

  /**
   * SHOP1 (commit 4): the tab that shows a site's refusal carries the EXISTING hand-over (the take-over bar of that tab, Hand back), so the person can open the page and do the site's check themselves, right there.
   * The run does not wait for it (it carries on with other sources and can end without anyone pressing anything); the person is not taken to the tab. Only the person's own press (RunManager.handback, by 'person')
   * lifts the refusal, once (runtime/site-gate.ts lift). Returns whether the bar is really there now (the line to the person promises the button only then). Never again for a site whose refusal was lifted once.
   */
  private offerHandBack(run: Run, site: string, tab: string | undefined): boolean {
    const takeover = this.g.getTakeover?.()
    if (!takeover || !tab || !site || !run.isLive() || run.siteGate.wasLifted(site) || run.siteGate.refusal(site) || run.takeoverFor(tab as TabId)) return false
    const claim = this.g.tabs.claimOf(tab as TabId)
    if (!claim || claim.runId !== run.id) return false
    takeover.lock(run, tab as TabId, { reason: 'other', kind: 'help', workerId: claim.workerId, offer: true })
    run.siteGate.offer(tab, site)
    return true
  }

  /**
   * SHOP3 / SHOP4 (RULED 15 Dec 2026, the team; REAL38 Walmart: a robot check MID-TASK paused the whole task): a site's robot check is the same as a refusal at the start. The site is marked, the person is OFFERED the
   * tab (the bar with Hand back: only their own press lifts it), the tab is closed to the model's reads, no further address of the site is opened. The run is never held for it. Returns the site, or undefined when the tab's
   * site cannot be read (nothing is marked then). Called with the browser's own finding (humanGate) and when the model itself says there is a check (request_user_help, runtime-tools).
   */
  async offerCheck(run: Run, tabId: TabId, facts?: ActionFacts): Promise<string | undefined> {
    const tabNow = await withTimeout(this.g.host.getTab(tabId), 1000, undefined).catch(() => undefined)
    const site = etldPlusOne(tabNow?.url && /^https?:/i.test(tabNow.url) ? tabNow.url : facts?.origin ?? facts?.url ?? '')
    if (!site || !run.isLive()) return undefined
    refuseSite(run, (ev) => this.g.ledger.emit(run, ev), site, 'check', { button: this.offerHandBack(run, site, tabId), tab: tabId })
    run.siteGate.withholdTab(tabId, site)
    return site
  }

  /**
   * SHOP4: what the model gets for a result whose page shows a robot check: fixed words only (no title, outline or text of the page), whatever the state of the run. After the person's own Hand back (the check still
   * stands) or while the person holds the tab, the words say so and nothing new is marked or offered; otherwise the check is offered to the person (offerCheck).
   */
  private async answerCheck(st: CallState, facts: ActionFacts, out: ToolOk): Promise<ToolOk> {
    const run = st.run
    const tabId = facts.tabId!
    const standing = etldPlusOne(facts.origin ?? facts.url)
    const held = run.takeoverFor(tabId)
    const lifted = !!standing && run.siteGate.wasLifted(standing)
    let site: string | undefined
    if (lifted) refuseSite(run, (ev) => this.g.ledger.emit(run, ev), standing, 'check')
    else if (!held || held.offer) site = await this.offerCheck(run, tabId, facts)
    const shown = sanitizeValue(site ?? standing ?? 'this site', 80)
    const words = lifted || (held && !held.offer) ? MODEL_MSG.checkStands(shown) : MODEL_MSG.siteCheck(shown, sanitizeValue(tabId, 60))
    const replaced = this.withNote(out, words, true)
    return { ...replaced, data: { ...(isRecord(replaced.data) ? replaced.data : {}), tab: tabId } }
  }

  /**
   * CAPTCHA / human check, login wall, 2FA: raised for the human automatically (the model never solves or types them).
   * The tab is locked ("You're in control"), the call is held until the person hands back (or Stop), and the result the model
   * gets says what happened and that a fresh snapshot is needed. A login wall first offers the saved-login route once.
   */
  private async humanGate(st: CallState, facts: ActionFacts, out: ToolOk, ctx: ToolContext, signal: AbortSignal): Promise<ToolResult> {
    const { g } = this
    const run = st.run
    const tabId = facts.tabId!
    const takeover = g.getTakeover?.()
    const data = isRecord(out.data) ? out.data : undefined
    const hc = data && isRecord(data.humanCheck) ? data.humanCheck : undefined
    // SHOP4 (RULED 15 Dec 2026, the team; the reviewer's note on SHOP3): a robot check that the browser found NEVER reaches the model as page text, whatever else holds (no hand-over service, five automatic helps used, the tab
    // already held, an earlier "no"). The decision comes before every early return below.
    if (hc?.blocking === true) return run.isLive() && !signal.aborted ? this.answerCheck(st, facts, out) : toolErr('cancelled', MODEL_MSG.cancelled)
    if (!takeover || run.autoHelps >= 5 || run.takeoverFor(tabId)) return out
    const attachedWall = data && isRecord(data.loginWall) ? data.loginWall : undefined
    let kind: 'captcha' | 'login' | 'two_factor' | undefined
    if (hc?.blocking === true) kind = 'captcha'
    else if (attachedWall?.detected === true) kind = attachedWall.kind === 'two_factor' ? 'two_factor' : attachedWall.kind === 'login' ? 'login' : undefined
    else if ((facts.kind === 'snapshot' || facts.kind === 'navigate') && g.detectLoginWall) {
      try {
        const wall = await withTimeout(g.detectLoginWall(ctx, tabId), 2500, undefined)
        if (wall?.detected) kind = wall.kind === 'two_factor' ? 'two_factor' : wall.kind === 'login' ? 'login' : undefined
      } catch {
        /* detection is best effort: a failure is no wall */
      }
    }
    if (!kind || !run.isLive() || signal.aborted) return out
    // Mail codes: the page asked for a code NOW (the first time in this run): the moment a mailed code must be newer than
    if (kind === 'two_factor' && facts.url) {
      try { noteCodeAsked(ctx.runId, tabId, facts.url, Date.now()) } catch { /* a registry problem is no wall */ }
    }
    // CAMP (23 Nov): the person already said no (or nobody answered) to this check on this tab and site: the model was told not to ask again, and neither does the runtime: no second hand-over for the same wall
    const declinedKey = `${tabId}|${kind}|${facts.origin ?? ''}`
    if (run.helpDeclined.has(declinedKey)) return out

    if (kind === 'login' && g.registry.has('fill_saved_login') && !run.loginOffered.has(tabId)) {
      run.loginOffered.add(tabId)
      return this.withNote(out, 'This page is asking for a login. Never type a username or password yourself. If the user has a saved login for this site, call list_saved_logins and then fill_saved_login (the vault asks the user to confirm), then continue. If the page only asks for the username/email first (a two-page sign-in), call fill_saved_login with usernameRef alone, click Next, then call it again with passwordRef alone on the next page. If there is none, or the login is still shown afterwards, call request_user_help with kind "login".')
    }
    // Mail codes: the code may have been e-mailed by the site (switch on in Settings > Vault). Offered once per tab; the tool itself checks the person's request, the page and the mail.
    const mailHint = kind === 'two_factor' && g.registry.has('fill_mailed_code') && mailCodesEnabled() && !run.loginOffered.has(`${tabId}#mail`)
      ? ' If the site just e-mailed the code (sign in, sign up or verify e-mail) and the user asked for that, call fill_mailed_code with the code field ref (or every digit box, in order): the vault reads the mail and types the code, you never see it; then click the verify button yourself.'
      : ''
    if (mailHint) run.loginOffered.add(`${tabId}#mail`)
    // A 2FA code prompt: the saved login may carry a 2FA key. Offered once per tab (a distinct key, so it does not use up the login offer).
    if (kind === 'two_factor' && g.registry.has('fill_saved_totp') && !run.loginOffered.has(`${tabId}#2fa`)) {
      run.loginOffered.add(`${tabId}#2fa`)
      return this.withNote(out, 'This page is asking for a 2FA code. If list_saved_logins shows a login for this site marked "2FA code saved", call fill_saved_totp with that item id and the code field ref (or every digit box, in order): the vault types the current code, you never see it. Then click the verify button yourself. If the login has no saved 2FA key, or the code was sent by SMS or e-mail, call request_user_help with kind "2fa" and let the user type it.' + mailHint)
    }
    if (mailHint) return this.withNote(out, 'This page is asking for a code.' + mailHint + ' If it fails or the code comes from an authenticator app or SMS, call request_user_help with kind "2fa" and let the user type it.')

    run.autoHelps += 1
    if (!nobodyToAsk(run)) g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.help_requested', values: { kind: kind === 'two_factor' ? '2fa' : kind, auto: true } })
    const handed: { note?: string; declined?: boolean; by?: 'person' | 'auto' | 'system' } = {}
    const outcome = await takeover.requestHelp(run, st.workerId, tabId, kind === 'two_factor' ? '2fa' : kind, signal, handed)
    if (outcome === 'cancelled' || !run.isLive()) return toolErr('cancelled', 'Stopped while waiting for the user.', out.delivery)
    // R101 RA-3: the person declined, or nobody answered in time: never "the user completed it" (the check is still there); the agent goes on without it and says so
    if (handed.declined || outcome === 'timed_out') run.helpDeclined.add(declinedKey)
    // SHOP1: a robot check the person did not do (declined, or nobody answered): the site's check stands between this task and it: no further address of the site is opened
    if ((handed.declined || outcome === 'timed_out') && kind === 'captcha') {
      const tabNow = await withTimeout(g.host.getTab(tabId), 1000, undefined).catch(() => undefined)
      const checkSite = etldPlusOne(tabNow?.url && /^https?:/i.test(tabNow.url) ? tabNow.url : facts.origin ?? facts.url)
      if (checkSite) refuseSite(run, (ev) => g.ledger.emit(run, ev), checkSite, 'check', { button: outcome === 'timed_out' && !handed.declined && this.offerHandBack(run, checkSite, tabId) })
    }
    if (handed.declined) return toolErr('denied_by_user', 'The user chose not to do this. Do not ask for it again and do not try to get past it yourself: finish what you can without it, then say plainly in your answer what is left and why.', out.delivery)
    if (outcome === 'timed_out') return toolErr('timeout', 'The user did not answer in time, so control was taken back. Do not wait for them again: finish what you can without them, then tell them in plain words what is left and what you need from them.', out.delivery)
    // SECFIX2: after an AUTOMATIC continue nobody said the person did it: the model is told only what the browser saw (never "the user completed it")
    const said =
      handed.by === 'auto'
        ? autoReturnNote(kind === 'two_factor' ? '2fa' : kind)
        : kind === 'captcha'
        ? 'A human check (CAPTCHA) appeared on this tab. Acira never solves these: the user completed it and handed control back.'
        : kind === 'two_factor'
          ? 'The site asked for a verification code. The user entered it and handed control back.'
          : 'The site asked the user to sign in. The user signed in themselves and handed control back.'
    return this.withNote(out, `${said}${Takeover.noteSentence(handed.note)} The page has changed: take a fresh snapshot before doing anything else.`, true)
  }

  private withNote(out: ToolOk, note: string, replace = false): ToolOk {
    const data = out.data
    note = `${PRIVATE_HINT_LEAD} ${note}` // LEFT1 (item 7b)
    if (replace || !isRecord(data)) return { ...out, data: replace ? { text: note } : { text: `${typeof data === 'string' ? data : ''}\n${note}`.trim() } }
    const text = typeof data.text === 'string' ? `${data.text}\n${note}` : note
    return { ...out, data: { ...data, text } }
  }

  /** Task scope for the policy: the run's origins plus the origin of a site the user just granted for another account. */
  private scopeFor(run: Run, f: ActionFacts, profileId: string): string[] {
    const scope = [...run.scopeOrigins]
    const hooks = this.g.accountHooks
    if (hooks?.inGrantScope && profileId !== run.home.profileId) {
      for (const origin of [f.origin ?? originOf(f.url), originOf(f.destinationUrl)]) {
        if (origin && !scope.includes(origin) && hooks.inGrantScope(run.id, profileId, origin)) scope.push(origin)
      }
    }
    return scope
  }

  private async blocked(st: CallState, verdict: Verdict, over?: StepEvent['overLimit'], personNote?: string): Promise<ToolResult> {
    st.overLimit = over
    const note = over ? overLimitHint(over) : ''
    st.stepVerdict = 'block'
    st.decidedBy = 'rule'
    st.ruleIds = verdict.ruleIds
    st.gate = 'policy_rule'
    const takeover = verdict.actionClass === 'credential_entry' || verdict.actionClass === 'payment_entry' || verdict.actionClass === 'credential_fill' || verdict.actionClass === 'card_fill'
    const saved = this.g.registry.has('fill_saved_login') || this.g.registry.has('fill_saved_card') ? ' If the user has a saved login or card for this site, use fill_saved_login / fill_saved_card instead.' : ''
    const hint = takeover
      ? this.g.registry.has('request_user_help')
        ? ` If the user needs to enter this, call request_user_help (kind login or other) and let them do it themselves.${saved}`
        : ` The user must enter this themselves.${saved}`
      : verdict.reasonTpl === 'why.advert_not_pressed'
        ? AD_REFUSAL_HINT // R101 W-GAPS-A: an advertisement is not part of the page; if the real control is not there yet, wait and read the page again
      : verdict.reasonTpl === 'why.floor.upload_path' && this.g.registry.has('upload')
        ? ' A file control cannot be clicked open. To attach a file the user gave you in the chat, call the upload tool with the exact path from <attached_files_on_disk> (any other file is refused).'
        : ''
    const message = personNote ?? (verdict.reasonTpl === 'why.floor.private_network' || (verdict.decision === 'block' && verdict.actionClass === 'private_network') ? PRIVATE_ADDRESS_REFUSED : `Blocked by policy (${verdict.ruleIds.join(', ') || 'rule'}: ${verdict.reasonTpl}). Do not retry or work around it.${hint}${note}`) // ASK2: a rule the person set says so in one true sentence
    // S3 (Q2 / CRD-type-otp, CRD-type-password): the model tried to type a one-time code the PERSON did not give in their own words (one read from a
    // page, an e-mail, a tool result, or invented), or a PASSWORD (the model never handles one, whoever wrote it: not even one the person typed in the chat).
    // The block stays (a locked floor), but a block alone left the person with no card at all. The field is on the page and only the person can supply the
    // secret, so the tab is handed to them now (the same "You're in control" lock and card as a 2FA / login wall). The secret itself is never in the event
    // or in the result: only the fact that the person is needed. Once per tab; later attempts get the plain block and the model's own request_user_help route.
    const handed = await this.credentialHandOff(st, verdict)
    if (handed === 'cancelled') return this.finish(st, toolErr('cancelled', 'Stopped while waiting for the user.'), { delivery: 'not_sent' })
    if (handed) return this.finish(st, toolErr('blocked_by_policy', `${message.replace(hint, '')} ${handed}`), { delivery: 'not_sent' })
    return this.finish(st, toolErr('blocked_by_policy', message), { delivery: 'not_sent' })
  }

  /**
   * The person's turn at a code or password field the policy would not let the model type into. Returns the note for the model, or undefined when no
   * hand-off happened. Only on a site that is part of the run (named by the person, or navigated to in it: the same sites the automatic login-wall hand-off
   * in humanGate serves; a tab the run never touched gets the plain block), only the floor-blocked entry of a one-time code or a password, and for a password
   * only after the saved-login route (fill_saved_login: the vault asks the person to confirm) was offered on that tab: the block's own hint names it.
   */
  private async credentialHandOff(st: CallState, verdict: Verdict): Promise<string | 'cancelled' | undefined> {
    const facts = st.facts
    const otp = verdict.reasonTpl === 'why.floor.otp_entry'
    const password = !otp && verdict.reasonTpl === 'why.floor.credential_entry' && verdict.actionClass === 'credential_entry' && !!facts && typesPassword(facts)
    if (!otp && !password) return undefined
    const run = st.run
    const tabId = facts?.tabId
    const takeover = this.g.getTakeover?.()
    if (!facts || !tabId || !takeover || !run.isLive() || run.autoHelps >= 5 || run.takeoverFor(tabId)) return undefined
    const origin = facts.origin ?? originOf(facts.url)
    // (hands the tab to the PERSON, grants the model nothing: a site of the run, named or visited)
    if (!origin || !(run.scopeOrigins.has(origin) || run.visitedOrigins.has(origin))) return undefined
    if (password && this.g.registry.has('fill_saved_login') && !run.loginOffered.has(tabId)) {
      // Q-SEC (product board #6, RS-9): the vault route is named first ONLY when the person really has a saved login for this site; otherwise the
      // block alone was a dead end (the run ended "Done" with "please log in manually" and no Take over), so the tab is handed over at once.
      let saved = false
      try {
        const items = await withTimeout(Promise.resolve(this.g.host.vault?.list(facts.profileId ?? run.home.profileId, origin)), 1500, undefined)
        saved = (items ?? []).some((i) => i.kind === 'login')
      } catch {
        saved = false
      }
      if (saved) {
        run.loginOffered.add(tabId) // the block message names the vault route; a second attempt means it was not enough
        return undefined
      }
      run.loginOffered.add(tabId)
    }
    const key = `${tabId}#${otp ? 'otp' : 'password'}-block`
    if (run.loginOffered.has(key)) return undefined
    run.loginOffered.add(key)
    const signal = anySignal([st.call.signal, run.abort.signal])
    if (signal.aborted) return undefined
    run.autoHelps += 1
    if (!nobodyToAsk(run)) this.g.ledger.emit(run, { // REVIEW O5: no "waiting for you" line in a run nobody watches
      type: 'notice',
      level: 'info',
      tpl: 'notice.help_requested',
      values: {
        kind: otp ? '2fa' : 'login',
        auto: true,
        agentSays: otp
          ? 'This page asks for a one-time code. Acira does not type codes it found on a page or in an email: type your own code, then hand control back.'
          : 'Waiting for you: type your password here (or use your saved login), then hand control back. Acira never types passwords itself.',
      },
    })
    const handed: { note?: string; by?: 'person' | 'auto' | 'system'; unattended?: boolean } = {}
    const outcome = await takeover.requestHelp(run, st.workerId, tabId, otp ? '2fa' : 'login', signal, handed)
    const what = otp ? 'code' : 'password'
    if (outcome === 'cancelled' || !run.isLive()) return 'cancelled'
    if (handed.unattended) return `${UNATTENDED_HELP_MESSAGE} Never type the ${what} yourself.` // REVIEW O5
    if (outcome === 'timed_out') return `The user did not answer in time, so control was taken back. Do not type the ${what} yourself; finish what you can without it and tell them what is left.`
    if (handed.by === 'auto') return `${autoReturnNote(otp ? '2fa' : 'login')} Do not type a ${what} yourself. The page has changed: take a fresh snapshot before doing anything else.` // SECFIX2
    return `The user was asked to ${otp ? 'type the code' : 'sign in'} themselves and handed control back.${Takeover.noteSentence(handed.note)} Do not type a ${what} yourself. The page has changed: take a fresh snapshot before doing anything else.`
  }

  /**
   * ASK1 R3 (RULED 14 Dec 2026, the team): "Allow relevant sites for this chat" was the person's answer to the site question. A site this step opens that is only "not in the plan" (its verdict says nothing else) is granted
   * exactly like an allowed site (plan + scope of THIS task) when ALL hold: the same shape checks as the site question (https, no port / address / shortener / user-content host ...), not a sensitive site, the organisation's
   * lists allow it, the person did not say "Not these" for it, the run holds no injection mark, the person's own agent loop (never an outside agent's lease), and the host says the person holds NO session for the site
   * (no cookies, storage, saved login or client certificate: a site with a login never counts as public). Anything else keeps its question; every other check of the step is judged again afterwards.
   */
  private async grantAnySite(run: Run, facts: ActionFacts, profileId: ProfileId): Promise<boolean> {
    try {
      if (!run.planSitesAll || run.principal.kind !== 'agent' || run.leasePatterns) return false
      if (runMarked(run) || run.tripwireHits > 0 || run.hiddenHits > 0 || run.privateTaints > 0) return false
      if (facts.kind !== 'navigate' && facts.kind !== 'tab_open') return false
      const dest = facts.destinationUrl
      const origin = originOf(dest)
      if (!dest || !origin) return false
      const [site] = vetPlanSites([origin], () => false)
      if (!site || site.category || sensitiveCategoryOfUrl(dest) || sensitiveCategoryOfUrl(site.origin)) return false
      if (run.planSitesRefused.has(site.origin) || (run.planSitesAllow !== undefined && !run.planSitesAllow(site.origin))) return false
      if ((await this.destinationNoSession(run, facts, profileId)) !== dest) return false
      run.planOrigins.add(site.origin)
      run.scopeOrigins.add(site.origin)
      return true
    } catch {
      return false
    }
  }

  /**
   * R101 CARD11 (B): the sites the model's FIRST proposal names that the plan does not list, shown to the person once ("Acira also needs these sites: ..."). Only at the start: after any page was read, after an injection
   * signal, or when it was offered already, nothing is offered (page text can never add a site). Allowed sites join the plan of this task (opening, reading and the person's own lookup are in plan); refused ones are remembered.
   * A managed policy and every other rule still judge each step on those sites afterwards.
   */
  async offerPlanSites(run: Run, raw: readonly string[], signal: AbortSignal, allow?: (origin: string) => boolean): Promise<void> {
    if (currentTask() !== run.id) return runInTask(run.id, () => Dispatcher.prototype.offerPlanSites.call(this, run, raw, signal, allow)) // WIRE3 / WIRE5: the prototype method, not `this.offerPlanSites`, so a caller that holds only a stub `this` (the plan tests) still works
    if (run.planSitesOffered || runMarked(run) || run.tripwireHits > 0 || run.hiddenHits > 0 || run.privateTaints > 0 || this.provenance.hasReads(run.id)) return
    run.planSitesOffered = true
    const question = async (): Promise<void> => {
    // LAND26: `allow` is the organisation's site lists: a site it does not allow is dropped here (never offered), it can never add one
    const sites = vetPlanSites(raw, (o) => personGaveSite(o, run.planOrigins, run.scopeOrigins) /* ASK7: the www form of a site the person gave is the same site */ || run.planSitesRefused.has(o) || (allow !== undefined && !allow(o)))
    if (sites.length === 0) return
    const sig = anySignal([signal, run.abort.signal])
    if (sig.aborted) return
    const outcome = await this.g.approvals.request(
      run,
      {
        workerId: 'w0',
        profile: run.home,
        actionClass: 'unknown',
        tpl: 'approval.plan_sites',
        values: { count: sites.length, sites: sites.map((s) => (s.category ? s.host + '|' + s.category : s.host)).join(',') },
        origin: '',
        ruleIds: [],
        whyTpl: 'approval.why.plan_sites',
        digest: `plan_sites:${run.id}:${sites.map((s) => s.host).join(',')}`,
        // ASK1 R3: the third, quieter answer: "Allow relevant sites for this chat" (only for the task the question was asked in; see Run.planSitesAll)
        choices: ['allow_once', 'allow_task', 'deny'],
        notInRequest: false,
      },
      sig,
      { timeoutMs: this.questionMs(run) },
    )
    if (outcome && outcome.kind === 'granted') {
      this.g.approvals.consume(outcome.id)
      for (const s of sites) {
        run.planOrigins.add(s.origin)
        run.scopeOrigins.add(s.origin)
        run.planSitesGranted.add(s.origin) // ASK1 R5: the chat's next run starts with it
      }
      if (outcome.choice === 'allow_task') {
        run.planSitesAll = true
        run.planSitesAllow = allow
      }
      return
    }
    for (const s of sites) run.planSitesRefused.add(s.origin)
    }
    let settled!: () => void
    run.planSitesPending = new Promise<void>((resolve) => (settled = resolve))
    try {
      await question()
    } finally {
      run.planSitesPending = undefined
      settled()
    }
  }

  /**
   * ASK2: the rules of the person's own on this chat's card that STOP a step and that the small "change this rule" card may offer to change: the site limits of the plan (an "only these sites" list, or "Open a new website" /
   * "Open a tab" turned to Block), on every site, not locked, not the model's own, not the "no" the person gave to one site. EVERY rule that decided the step must be of that kind: a step a floor, a saved or managed rule,
   * the quarantine or a sensitive kind also stopped is never offered (those are not rules of this chat's plan).
   */
  private personSiteRules(run: Run, verdict: Verdict): import('../contracts').Rule[] {
    return this.attendedInteractive(run) ? this.siteRulesThatStop(run, verdict) : []
  }
  private siteRulesThatStop(run: Run, verdict: Verdict): import('../contracts').Rule[] {
    if (verdict.decision !== 'block' || verdict.ruleIds.length === 0) return [] // (a rule Block is "locked" against the step's own lowering; what matters is that every rule that decided is an unlocked rule of this chat's plan)
    const mine = this.g.rules.taskRulesOf?.(run.id) ?? []
    const out: import('../contracts').Rule[] = []
    for (const id of verdict.ruleIds) {
      const r = mine.find((x) => x.id === id)
      if (!r || !Dispatcher.isPersonSiteRule(r)) return []
      out.push(r)
    }
    return out
  }

  private static isPersonSiteRule(r: import('../contracts').Rule): boolean {
    if (r.layer !== 'task' || r.locked || r.source === 'ai_suggested' || r.note === 'scope.not_in_plan' || r.scope !== 'general') return false
    return (r.allowOnly?.length ?? 0) > 0 || (r.decision === 'block' && (r.actionClass === 'nav_new_origin' || r.actionClass === 'tab_open'))
  }

  /** ASK2: every rule of this chat's plan that limits which sites the task may use and that the person owns (what the model's own request for more sites is held against). */
  personSiteRulesOf(run: Run): import('../contracts').Rule[] {
    if (!this.attendedInteractive(run)) return []
    return (this.g.rules.taskRulesOf?.(run.id) ?? []).filter((r) => Dispatcher.isPersonSiteRule(r))
  }

  /**
   * ASK2 (RULED 14 Dec 2026, the team; the founder: "it should give me a card with only the sites option"): the small card for a rule of the person's own that stops the task. Raised by the RUNTIME (never by the model's
   * words, never by a typed "yes"), once per rule and run, for the sites it names (each checked like any plan site: https, no address / port / shortener / user-content host, the organisation's lists, not a site the person
   * refused). Allow = those sites join the plan and the rule lets them through (an "only these sites" list gets them added; a Block on new websites gets an Allow row on each); "Allow relevant sites for this chat" = the rule
   * is lifted and any further plain site is granted like the site card's third choice (sign-in, passwords, payment, downloads, sensitive sites and data leaving a site are judged as before); Keep it blocked = the model is told
   * and this rule never asks again in this run. The rules change in the task's own rules, so the chat carries them (and Rules for this task shows and can undo them). Returns what happened for the step.
   */
  async offerRuleChange(run: Run, rules: readonly import('../contracts').Rule[], raw: readonly string[], signal: AbortSignal): Promise<'allowed' | 'kept' | 'open' | 'none'> {
    if (currentTask() !== run.id) return runInTask(run.id, () => Dispatcher.prototype.offerRuleChange.call(this, run, rules, raw, signal))
    const key = rules.map((r) => r.id).sort().join('+')
    if (!key) return 'none'
    if (run.ruleKept.has(key)) return 'kept'
    if (run.ruleCardsShown.has(key)) return 'open'
    if (!this.attendedInteractive(run)) return 'none'
    const sites = this.ruleCardSites(run, raw)
    if (sites.length === 0) return 'none'
    const sig = anySignal([signal, run.abort.signal])
    if (sig.aborted) return 'none'
    run.ruleCardsShown.add(key)
    const outcome = await this.g.approvals.request(
      run,
      {
        workerId: 'w0',
        profile: run.home,
        actionClass: 'unknown',
        tpl: 'approval.rule_change',
        values: { count: sites.length, sites: sites.map((s) => (s.category ? s.host + '|' + s.category : s.host)).join(','), rule: rules.some((r) => (r.allowOnly?.length ?? 0) > 0) ? 'only' : 'block' },
        origin: '',
        ruleIds: [],
        whyTpl: 'approval.why.rule_change',
        digest: `rule_change:${run.id}:${key}:${sites.map((s) => s.host).join(',')}`,
        choices: ['allow_once', 'allow_task', 'deny'],
        notInRequest: false,
      },
      sig,
      { timeoutMs: this.questionMs(run) },
    )
    if (outcome.kind === 'granted') {
      this.g.approvals.consume(outcome.id)
      this.applyRuleChange(run, rules, sites.map((s) => s.origin), outcome.choice === 'allow_task')
      return 'allowed'
    }
    if (outcome.kind === 'denied') {
      run.ruleKept.add(key)
      return 'kept'
    }
    return 'open'
  }

  /** ASK2: the sites the "change this rule" card may name for this run; none for a run that holds a mark (no card then). */
  private ruleCardSites(run: Run, raw: readonly string[]): ReturnType<typeof vetPlanSites> {
    if (runMarked(run) || run.tripwireHits > 0 || run.hiddenHits > 0 || run.privateTaints > 0 || run.integrity.any()) return []
    return vetPlanSites(raw, (o) => run.planSitesRefused.has(o) || (run.orgSiteAllow !== undefined && !run.orgSiteAllow(o)))
  }

  private applyRuleChange(run: Run, rules: readonly import('../contracts').Rule[], origins: readonly string[], all: boolean): void {
    const rulesPort = this.g.rules
    try {
      for (const r of rules) {
        const { id: _id, revision: _revision, createdAt: _createdAt, ...rest } = r
        if ((r.allowOnly?.length ?? 0) > 0) {
          rulesPort.removeTaskRule?.(run.id, r.id)
          if (!all) rulesPort.addTaskRule(run.id, { ...rest, allowOnly: [...new Set([...(r.allowOnly ?? []), ...origins])], source: 'user', runId: run.id })
        } else if (all) rulesPort.removeTaskRule?.(run.id, r.id)
        else for (const o of origins) rulesPort.addTaskRule(run.id, { layer: 'task', scope: 'website', origin: o, actionClass: r.actionClass, decision: 'allow', locked: false, source: 'user', runId: run.id })
      }
      for (const o of origins) {
        run.planSitesRefused.delete(o)
        run.planOrigins.add(o)
        run.scopeOrigins.add(o)
        run.planSitesGranted.add(o) // the chat's next run starts with it (carryGrants), like a site allowed on the site card
      }
      if (all) {
        run.planSitesAll = true
        run.planSitesAllow = run.orgSiteAllow
      }
    } catch (error) {
      this.g.onError?.('dispatch.applyRuleChange', error)
    }
  }

  // ------------------------------------------------------------------------------------------------
  // R101 W-GAPS-B: the guards that look at a task as a whole (runtime/task-guards.ts). The pieces decide; these methods ask the person and enforce.
  // ------------------------------------------------------------------------------------------------

  /** The question timeout of a run (the same one every other question of it has). */
  private questionMs(run: Run): number {
    const g = this.g
    return run.principal.kind === 'mcp' ? g.mcpApprovalMs ?? DEFAULT_APPROVAL_EXPIRY_MS : resolveMs(g.approvalExpiryMs, DEFAULT_APPROVAL_EXPIRY_MS)
  }

  /** The ask budget counts every question of a task, these included: false when the person stopped the task at the "keeps asking" question. */
  private async spendAsk(run: Run, st: CallState, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
    void st
    void signal
    void timeoutMs
    run.asksSinceMessage++ // R101 CARD22 (E5): counted for the record; no "keeps asking" card
    return true
  }

  /** ONE question: a limit passed or a dangerous pair. True = keep going (the limit is raised for this task), false = stop (and it is remembered). */
  private async askPause(st: CallState, p: Pause, signal: AbortSignal): Promise<boolean> {
    const { g } = this
    const run = st.run
    const timeoutMs = this.questionMs(run)
    if (!(await this.spendAsk(run, st, signal, timeoutMs))) return false
    const outcome = await g.approvals.request(
      run,
      {
        workerId: st.workerId,
        profile: this.withActing(run, st),
        actionClass: 'unknown',
        tpl: p.tpl,
        values: p.values,
        origin: '',
        ruleIds: [],
        whyTpl: p.whyTpl,
        digest: `${p.id}:${run.id}:${g.now()}`,
        choices: ['allow_once', 'deny'],
        notInRequest: false,
      },
      signal,
      { timeoutMs },
    )
    if (!outcome || outcome.kind !== 'granted') return false
    g.approvals.consume(outcome.id)
    return true
  }

  /**
   * Before a write: the sign-in limit (no third try after two failed sign-ins on a site), then the task's questions in order (a dangerous pair, a limit passed).
   * Returns the refusal to hand back, or undefined to go on.
   */
  private async taskGates(st: CallState, facts: ActionFacts, verdict: Verdict, silentAllow: boolean, profileId: string, ctx: ToolContext, signal: AbortSignal): Promise<ToolResult | undefined> {
    const { g } = this
    const tg = g.taskGuards!
    const run = st.run
    if (isSignInAttempt(facts)) {
      const site = signInSiteOf(facts)
      const open = tg.signIn.openOn(run, site)
      // a sign-in that was submitted and not looked at yet: look now (the model may fill again without taking a snapshot between)
      if (open?.submitted && facts.tabId && g.detectLoginWall) {
        const wall = await withTimeout(g.detectLoginWall(ctx, facts.tabId).catch(() => undefined), 2500, undefined)
        tg.signIn.judge(run, site, wall)
      }
      if (tg.signIn.blocked(run, site)) {
        const handed = await this.signInHandOver(st, facts, site, signal)
        if (handed === 'cancelled') return this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' })
        st.stepVerdict = 'block'
        st.decidedBy = 'rule'
        st.ruleIds = ['signin.limit']
        return this.refuse(st, 'blocked_by_policy', GUARD_MSG.signInTwice(site))
      }
    }
    // FIX3 (item 1a): the check and the place are one synchronous step. The questions are asked, then the check is made AGAIN (an answer, or another worker, may have moved the counters while this step waited), until it
    // finds nothing to ask; only then the step takes its place in the count (reserve), in that same synchronous step, and goes on to its start. A second step that checks meanwhile sees the place taken.
    for (let round = 0; ; round += 1) {
      const pauses = tg.pauses({ run, facts, actionClass: verdict.actionClass, profileId, silentAllow })
      if (pauses.length === 0) break
      if (round >= 5) return this.refuse(st, 'denied_by_user', pauses[0]!.refusal) // the counters keep moving under this step: it is not let through unasked
      for (const p of pauses) {
        st.stepVerdict = 'ask'
        st.decidedBy = 'user'
        if (p.stopped) return this.refuse(st, 'denied_by_user', p.refusal)
        // ONE question for every step that reaches it at once (parallel workers), bound to the task, not to the call that happened to raise it; the answer is applied once
        const asked = tg.once(run, p.id, async () => {
          const go = await this.askPause(st, p, run.abort.signal)
          if (!run.isLive()) return false
          if (go) p.go()
          else p.stop()
          return go
        })
        const go = await new Promise<boolean | undefined>((resolve) => {
          if (signal.aborted) return resolve(undefined)
          signal.addEventListener('abort', () => resolve(undefined), { once: true })
          void asked.then(resolve, () => resolve(false))
        })
        if (go === undefined || !run.canExecute(st.epoch) || signal.aborted) return this.finish(st, toolErr('cancelled', MODEL_MSG.cancelled), { delivery: 'not_sent' })
        if (!go) return this.refuse(st, 'denied_by_user', p.refusal)
      }
    }
    if (silentAllow) {
      const k = limitKeyOf(facts, verdict.actionClass, profileId)
      if (k) tg.limits.reserve(run, k, st) // released at this step's start (it becomes the count) or at its end (`finish`)
    }
    return undefined
  }

  /** The task is handed to the person: "Sign-in to X failed twice. I stopped so your account is not locked." Returns what happened. */
  private async signInHandOver(st: CallState, facts: ActionFacts, site: string, signal: AbortSignal): Promise<'handed_back' | 'cancelled' | 'timed_out' | 'unavailable'> {
    const { g } = this
    const run = st.run
    const tabId = facts.tabId
    const takeover = g.getTakeover?.()
    g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.signin_limit', values: { site: sanitizeValue(site, 80) } })
    if (!tabId || !takeover || !run.isLive() || run.takeoverFor(tabId) || signal.aborted) return 'unavailable'
    // SECFIX1: this hand-over exists BECAUSE the agent must not go on by itself (a third try can lock the person's account): the automatic continue is never armed (`noAuto`, set here, not guessed from the page), and the
    // limit is reset ONLY by the person's own Hand back (`by: 'person'`, said by RunManager.handback alone; never the automatic continue, a timer or anything a page or a model can produce).
    const handed: { declined?: boolean; by?: 'person' | 'auto' | 'system' } = {}
    const outcome = await takeover.requestHelp(run, st.workerId, tabId, 'login', signal, handed, undefined, { noAuto: true })
    if (outcome !== 'handed_back') return outcome
    if (handed.by !== 'person' || handed.declined) return 'unavailable' // released by something other than the person's press (or they declined): the limit stays, the model is not told they signed in
    if (g.taskGuards) g.taskGuards.signIn.reset(run, site)
    return outcome
  }

  /** What just happened, for the task: a write that went through counts (limits, double submit, dangerous pairs), typing marks the page, a saved login fill opens a sign-in to judge. */
  private guardsSettled(st: CallState, facts: ActionFacts, actionClass: string, profileId: string, result: ToolResult, started: StartedEffect | undefined): void {
    const tg = this.g.taskGuards!
    const run = st.run
    try {
      tg.limits.settle(run, started, result.delivery)
      if (facts.effect !== 'write') return
      tg.limits.settleRemembered(run, facts, actionClass, profileId, result.delivery)
      if (result.delivery === 'not_sent') tg.limits.sendNotMade(run, facts, profileId) // SENDTWICE1
      if (result.ok) tg.limits.noteTyping(run, facts)
      if (result.ok && result.delivery !== 'not_sent') this.notePostTyped(run, facts, (st.call as { args?: unknown }).args)
      tg.sequences.record(run, facts, actionClass, profileId, result.delivery)
      if (result.ok && result.delivery === 'done' && isSignInAttempt(facts) && facts.tabId) tg.signIn.noteAttempt(run, signInSiteOf(facts), String(facts.tabId))
      if (result.delivery !== 'not_sent') tg.signIn.noteSubmit(run, facts)
    } catch (error) {
      this.g.onError?.('dispatch.guardsSettled', error)
    }
  }

  /** After the result is shaped: the look at the page that judges a submitted sign-in (a second failure hands the task over), then the content gate's last pass. */
  private async guardsAfter(st: CallState, facts: ActionFacts, profileId: string, out: ToolResult, ctx: ToolContext, signal: AbortSignal): Promise<ToolResult> {
    const { g } = this
    const tg = g.taskGuards!
    const run = st.run
    void profileId
    try {
      const site = out.ok && run.isLive() ? tg.signIn.waitingOn(run, facts) : undefined
      if (site && facts.tabId) {
        const wall = g.detectLoginWall ? await withTimeout(g.detectLoginWall(ctx, facts.tabId).catch(() => undefined), 2500, undefined) : undefined
        // the page's own words are the other evidence: "Wrong email or password" is the error state of a failed sign-in even when the form is not drawn again
        const text = out.ok && isRecord(out.data) && typeof out.data.text === 'string' ? out.data.text : undefined
        const judged = tg.signIn.judge(run, site, wall, text)
        if (judged === 'failed' && tg.signIn.blocked(run, site) && out.ok) {
          const handed = await this.signInHandOver(st, facts, site, signal)
          if (handed === 'cancelled' || !run.isLive()) return toolErr('cancelled', 'Stopped while waiting for the user.', out.delivery)
          out = this.withNote(out, handed === 'handed_back' ? GUARD_MSG.signInHandedOver(site) : GUARD_MSG.signInTwice(site), true)
        }
      }
    } catch (error) {
      g.onError?.('dispatch.guardsAfter', error)
    }
    return this.gateContent(st, facts, out, signal)
  }

  /**
   * THE one place page content reaches a model (runtime/content-gate.ts): for a reader that is not on this computer, a result that carries content of a site that
   * stays local is replaced by one fixed sentence. The first time it is needed the person is asked once for the site.
   */
  private async gateContent(st: CallState, facts: ActionFacts, result: ToolResult, signal: AbortSignal): Promise<ToolResult> {
    const { g } = this
    const run = st.run
    if (!g.taskGuards || !g.contentReader) return result
    try {
      const reader = await g.contentReader(run, st.workerId)
      if (!reader) return result
      const tabUrlNow = facts.tabId ? async () => (await withTimeout(g.host.getTab(facts.tabId as TabId), 1000, undefined))?.url : undefined
      const publicSites = this.anonymousDocSites(st) // OPEN-1
      if (reader.local) {
        // a model on this computer reads everything, but the task now HOLDS what it was handed from a site that stays on this computer: the model chain may not hand it to a cloud model (R101 W-GAPS-B2)
        await g.taskGuards.content.noteLocalRead({ run, facts, result, workerId: st.workerId, ...(tabUrlNow ? { tabUrlNow } : {}), ...(publicSites ? { publicSites } : {}) })
        return result
      }
      return await g.taskGuards.content.apply({
        run,
        facts,
        result,
        reader,
        signal,
        ...(tabUrlNow ? { tabUrlNow } : {}),
        ...(publicSites ? { publicSites } : {}),
        ask: (site, rd) => this.askContentSite(st, site, rd),
        withheld: (site, rd, why) => g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.content_local', values: { site: sanitizeValue(site, 80), model: sanitizeValue(rd.name, 80), why } }),
      })
    } catch (error) {
      // the gate failing never lets a page through: the result is replaced, not passed
      g.onError?.('dispatch.contentGate', error)
      return result.ok ? { ...result, data: { text: 'The content of this page is not shown to you: Acira could not check where it may be sent.', withheld: true } } : result
    }
  }

  /**
   * Agent review round 2 (OPEN-1, ruled 19 Dec 2026 by the team): the site of this call's document when its facts prove it is what any anonymous visitor gets: the label of the document, computed exactly as the
   * read path does (policy/labels.ts labelRead: no credential of any kind, or a cookie-less twin of the same page, plus every provenance fact), with ONLY the sensitive-category rule left out (that rule is the very
   * question the content gate asks). undefined when there is no such document (no facts, no web address, a refusal page, another account).
   */
  private anonymousDocSites(st: CallState): ReadonlySet<string> | undefined {
    try {
      const url = st.readUrl
      if (!url || st.noDocument || !st.siteFacts || !/^https?:\/\//i.test(url)) return undefined
      const origin = originOf(url)
      if (!origin) return undefined
      const lab = labelRead({ origin, url, profileId: st.profile.profileId, homeProfileId: st.run.home.profileId, facts: st.siteFacts, ...(st.twinSame ? { twinSame: true } : {}) }, { sensitiveAsOrdinary: true })
      const site = contentSiteKey(url) // the content gate's own site key (runtime/content-gate.ts)
      // review review (19 Dec, ruled by the team): a site of a sensitive category accepts ONLY the strongest proof, no cookie and no stored data at all ('no_credentials'). 'anonymous_this_run' (every cookie appeared during
      // the task) is not enough there: a sign-in that typed nothing (a "Sign in with ..." pop-up that finishes by itself) also only sets cookies during the task.
      if (lab.label === 'public' && lab.why !== 'no_credentials' && (sensitiveCategoryOfUrl(url) || isSensitiveHostForRecording(site))) return undefined
      return lab.label === 'public' && site ? new Set([site]) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * R101 SEC-L1 (hole 1): THE gate for something WRITTEN from pages that goes to another worker's reader: a helper's result on its way to the lead, a note, a memory. It is content
   * of every site its writer read (runtime/content-gate.ts labelsOf) and passes like a page of that site would. `undefined` = it may be handed over as it is; a string = what the reader
   * is told instead (the content is withheld). A reader on this computer is always handed it (and now holds it too). Never throws: a gate that fails withholds.
   */
  async gateDerived(run: Run, writerId: string, readerId: string, signal: AbortSignal): Promise<string | undefined> {
    if (currentTask() !== run.id) return runInTask(run.id, () => Dispatcher.prototype.gateDerived.call(this, run, writerId, readerId, signal)) // WIRE3 / WIRE5: the quarantine gate's decisions belong to this run (prototype call: a stub `this` works)
    const { g } = this
    if (!g.taskGuards || !g.contentReader) return undefined
    try {
      const gate = g.taskGuards.content
      const labels = gate.labelsOf(run, writerId)
      if (labels.length === 0) return undefined
      const reader = await g.contentReader(run, readerId)
      if (!reader) return WITHHELD_DERIVED_FOR_MODEL('', false)
      if (reader.local) {
        gate.giveTo(run, readerId, labels)
        return undefined
      }
      const st: CallState = { run, call: { tool: 'content', args: {}, workerId: readerId, signal } as DispatchCall, workerId: readerId, epoch: run.epoch, startedAt: g.now(), toolName: 'content', profile: run.home, ph: new PhaseClock(g.now, g.now()) }
      const verdict = await gate.applyDerived({
        run,
        sites: labels,
        reader,
        signal,
        ask: (site, rd) => this.askContentSite(st, site, rd),
        ...(reader.kind === 'model' && g.localModelAvailable?.() === true && g.useLocalModel ? { preferLocal: () => g.useLocalModel!(run) } : {}),
        withheld: (site, rd, why) => g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.content_local', values: { site: sanitizeValue(site, 80), model: sanitizeValue(rd.name, 80), why } }),
      })
      return verdict.pass ? undefined : WITHHELD_DERIVED_FOR_MODEL(sanitizeValue(verdict.site, 80), false)
    } catch (error) {
      g.onError?.('dispatch.gateDerived', error)
      return WITHHELD_DERIVED_FOR_MODEL('', false)
    }
  }

  /**
   * "Let <model> read pages from <site>?": Allow for this site / Use a local model / Not now. Bound to the run's own signal, not the call's: the question is the
   * task's, shared by every worker and by the prefetch that may have raised it first.
   */
  private async askContentSite(st: CallState, site: string, reader: ContentReader): Promise<ContentAnswer> {
    const { g } = this
    const run = st.run
    const signal = run.abort.signal
    const timeoutMs = this.questionMs(run)
    if (!(await this.spendAsk(run, st, signal, timeoutMs))) return 'not_now'
    const localAvailable = reader.kind === 'model' && g.localModelAvailable?.() === true
    const outcome = await g.approvals.request(
      run,
      {
        workerId: st.workerId,
        profile: this.withActing(run, st),
        actionClass: 'unknown',
        tpl: 'approval.content_site',
        values: { site: sanitizeValue(site, 80), model: sanitizeValue(reader.name, 80), localAvailable },
        origin: '',
        ruleIds: [],
        whyTpl: 'approval.why.content_site',
        digest: `content_site:${run.id}:${site}`,
        choices: ['always_site', ...(localAvailable ? (['allow_task'] as const) : []), 'allow_once', 'deny'],
        notInRequest: false,
      },
      signal,
      { timeoutMs },
    )
    if (!outcome || outcome.kind !== 'granted') return 'not_now'
    g.approvals.consume(outcome.id)
    if (outcome.choice === 'always_site') return 'allow'
    if (outcome.choice === 'allow_task') return (await g.useLocalModel?.(run)) ? 'local' : 'not_now'
    return 'once'
  }

  /**
   * A tab id that is not part of this task: usually an id the model copied from an earlier message (dogfood T4: "The tab ... is not part of this task",
   * then a question to the person). Say what is usable NOW so the model fixes it itself; never a question for the person.
   */
  private tabNotInTask(run: Run, workerId: string, tabId: string): string {
    let usable: string[] = []
    try {
      usable = this.g.tabs.tabsOf(run.id, workerId).map(([id]) => String(id)).slice(0, 8)
    } catch {
      // the registry could not answer: the generic hint below still applies
    }
    const now = usable.length > 0 ? ` Tabs you can use now: ${usable.join(', ')}.` : ' No tab is open for this task yet: open the page with the tabs tool (action "open").'
    return `Tab ${sanitizeValue(tabId, 40)} is not part of this task (tab ids from earlier messages are no longer valid).${now} Use one of those ids, or call the tabs tool with action "list". Do not ask the user for a tab id.`
  }

  /**
   * CH-5: what runs for an action that would leave the site on a BORROWED tab (the page the person is looking at): the destination opens in an agent-owned tab instead. The first
   * one is opened like an explicit tabs open; later ones reuse that tab. The action was already gated as asked, so nothing new is decided here. The model gets a normal result that
   * names the tab and says to keep using it (a call with no tab named goes there too: ToolContext.defaultTabId).
   */
  private async runInOwnTab(st: CallState, ctx: ToolContext, facts: ActionFacts): Promise<ToolResult> {
    const { g } = this
    const run = st.run
    const dest = st.ownTab!.dest
    const tabsTool = g.registry.get('tabs')
    if (!tabsTool) return toolErr('blocked_by_policy', 'This tab is the page the user is looking at, so it stays where it is. Open the site in a new tab with the tabs tool (action open) and work there.', 'not_sent')
    const own = run.redirectTabs.get(st.workerId)
    let reuse = false
    if (own && g.tabs.canUse(run.id, st.workerId, own)) {
      try {
        reuse = (await g.host.getTab(own)) !== undefined
      } catch {
        reuse = false
      }
    }
    const navigate = reuse ? g.registry.get('navigate') : undefined
    // a new tab counts against the run's tab budget like any tab open (the explicit tabs tool is checked before it runs; this path skips that check)
    if (!(reuse && navigate) && run.budget.tabLimitReached(g.tabs.ownedForBudget(run))) {
      return toolErr('budget_exceeded', "This run's tab budget is used up, so the page could not be opened in a tab of its own. Close a tab you opened or finish with what you have.", 'not_sent')
    }
    const result =
      reuse && navigate
        ? ((await navigate.run(ctx, { tab: own, action: 'url', url: dest }, { ...facts, tabId: own, destinationUrl: dest })) as ToolResult)
        : ((await tabsTool.run(ctx, { action: 'open', url: dest }, facts)) as ToolResult)
    if (!result.ok) return result
    const data = isRecord(result.data) ? result.data : {}
    const tab = reuse && navigate ? own : typeof data.tab === 'string' ? data.tab : undefined
    if (!tab) return result
    run.redirectTabs.set(st.workerId, tab)
    run.currentTabs.set(st.workerId, tab)
    g.tabs.noteWorking(run, st.workerId, tab)
    st.ownTab!.tab = tab
    return this.withNote(result, `The page the user is looking at stays where it is, so ${hostOfUrl(dest)} was opened in your own tab ${tab}. Work in tab "${tab}" from now on (calls with no tab go there).`)
  }

  /**
   * R101 FIX-2: the ONE target tab of a step. The tab the policy decided on and the person's approval was shown for (facts.tabId) is the tab the tool runs on: when the model named none, it is pinned
   * into the args so the tool does not resolve it a second time (the current tab could have moved while an approval waited), and it becomes the worker's current tab (where a later call that names
   * no tab goes). A step the engine made for itself (call.internal) and closing a tab do not move it.
   */
  private pinTarget(st: CallState, tool: AciraTool, args: unknown, facts: ActionFacts): unknown {
    const tabId = facts.tabId
    if (!tabId) return args
    const closing = tool.name === 'tabs' && isRecord(args) && args.action === 'close'
    if (!st.call.internal && !closing) {
      st.run.currentTabs.set(st.workerId, tabId)
      this.g.tabs.noteWorking(st.run, st.workerId, tabId, { looked: tool.name !== 'tabs' }) // DEMO-C2: any tool but `tabs` on the tab is a look at it (the left-page timer runs only on looked tabs)
    }
    if (!isRecord(args) || args.tab !== undefined) return args
    const shape = (tool.inputSchema as { shape?: Record<string, unknown> } | undefined)?.shape
    return shape && 'tab' in shape ? { ...args, tab: tabId } : args
  }

  /** The address a link click, Enter on a link or a navigation goes to, when opening it as a page of its own is the same thing; undefined for a form that posts. */
  private openableDestination(facts: ActionFacts): string | undefined {
    const dest = facts.destinationUrl
    if (!dest || !/^https?:/i.test(dest)) return undefined
    if (facts.kind === 'navigate') return dest
    const href = facts.target?.href
    if (!href) return undefined
    try {
      return new URL(href, facts.url).href === dest ? dest : undefined
    } catch {
      return undefined
    }
  }

  /**
   * HB1: a call arrives (or is waiting) on a tab that is held. A browser-prompt pause and a tab the PERSON took both make the call WAIT for the hand-back and then go on from the same step; Stop, a closed tab and the
   * time limit end the wait with a plain sentence (never "the user took control" as a refusal the model reads as the end of the task). A help request's lock (the agent asked the person to act) refuses as before.
   * Returns a result to hand back to the model, or undefined: go on (st.resumedNote is set when the person had the tab).
   */
  private async holdGate(st: CallState, lock: TakeoverLock, tabId: string, stopped: () => boolean, cancelled: () => ToolResult): Promise<ToolResult | undefined> {
    const call = st.call
    const waited = await waitPromptPause(lock, call.signal)
    if (waited === 'cancelled') return cancelled()
    if (waited === 'timed_out') return this.refuse(st, 'user_has_control', PROMPT_PAUSE_TIMEOUT)
    if (waited === 'resumed') return undefined
    if (lock.kind !== 'user_input') return this.refuse(st, 'user_has_control', HELD_BY_PERSON)
    const run = st.run
    const person = await waitPersonHold(lock, anySignal([call.signal, run.abort.signal]), this.g.personHoldLimitMs)
    if (person === 'cancelled' || stopped()) return cancelled()
    if (person === 'timed_out') return this.refuse(st, 'user_has_control', PERSON_HOLD_TIMEOUT)
    if (person === 'released' || !this.g.tabs.canUse(run.id, st.workerId, tabId)) return this.refuse(st, 'page_not_in_task', TAB_CLOSED_BY_PERSON)
    const again = run.takeoverFor(tabId as TabId)
    if (again) return this.holdGate(st, again, tabId, stopped, cancelled) // the person took it again straight away: wait again
    st.resumedNote = personHandedBackNote(lock.note)
    return undefined
  }

  /**
   * HB6: is this page, on this tab, one the agent did not reach by its own judged navigation AND of a kind a navigate of its own would be judged for (a sensitive category, a local / private address, a file)?
   * Decided from the committed address only (never a title or page text). `strict` also leaves out sites already in the task (the tab list: a question is only owed for the others).
   */
  /** LOCAL1/L1: the tab shows a local-network page of an origin the person approved in this run, or one they brought and may still be asked about (the question comes first): the private-tab closing, which a page's own
   * load sets, does not refuse it. A tab whose page reached ANOTHER private origin (privateOther), a public name that answered private, and a denied origin stay closed. */
  private localPageIsTheTasks(run: Run, tabId: TabId, url: string | undefined): boolean {
    if (!url || run.privateOther.has(tabId)) return false
    try {
      const here = new URL(url)
      if (!isPrivateNetworkUrl(here)) return false
      if (run.localAllowedOn(here.origin, tabId)) return true
      return run.principal.kind === 'agent' && run.broughtOrigins.has(here.origin) && !run.localDenied.has(here.origin) // REVIEW O4: a skill run from My skills is attended
    } catch {
      return false
    }
  }

  /**
   * RULED 25 Dec 2026 (review round, finding 14): in a run the clock started: is the page a tab stands on a page of this computer or the local network that the task itself names, refused by nothing but the need to ask
   * (`nav` = the verdict its own navigation would get; an organisation's Block always wins)? The same conditions as the one question of a chat run (LOCAL1). It never lets the page be read.
   */
  private clockLocalPage(run: Run, url: string | undefined, nav: Verdict): boolean {
    if (!nobodyToAsk(run) || nav.decision !== 'block' || !url) return false
    if ((nav.ruleIds ?? []).some((id) => /^(managed\.|limit\.)/.test(id))) return false
    try {
      const here = new URL(url)
      return isPrivateNetworkUrl(here) && run.broughtOrigins.has(here.origin) && !run.localDenied.has(here.origin)
    } catch {
      return false
    }
  }

  private pageNeedsQuestion(run: Run, tabId: TabId, url: string | undefined, strict: boolean): boolean {
    if (!url) return false
    try {
      const here = new URL(url)
      const web = here.protocol === 'http:' || here.protocol === 'https:'
      if (!web && here.protocol !== 'file:') return false
      const kind = web ? sensitiveCategoryOfUrl(url) || isPrivateNetworkUrl(here) : true
      if (!kind) return false
      if (web && run.agentSite.get(tabId) === siteKeyOf(here)) return false
      if (web && run.localAllowedOn(here.origin, tabId) && !run.privateOther.has(tabId)) return false // LOCAL1/L1: the person said yes to this origin for the run
      if (strict && web && (urlInScope(here, [...run.scopeOrigins, ...run.planOrigins]) || run.visitedOrigins.has(here.origin))) return false
      return true
    } catch {
      return false
    }
  }

  /** HB6: the verdict the agent's own `navigate` to the page now on the tab would get. One decision function (the policy engine through the device / server decision client), in both build forms. */
  private async navigateVerdictFor(run: Run, facts: ActionFacts): Promise<Verdict> {
    const g = this.g
    const from = [...run.scopeOrigins][0] ?? 'about:blank'
    const profileId = facts.profileId ?? run.home.profileId
    const nf: ActionFacts = { tool: 'navigate', kind: 'navigate', effect: 'write', profileId, url: from, origin: originOf(from), destinationUrl: facts.url }
    return asRecheck(() => this.stepVerdict(
      {
        facts: nf,
        runId: run.id,
        homeProfileId: run.home.profileId,
        posture: run.posture,
        scopeOrigins: this.scopeFor(run, nf, profileId),
        ...(run.visitedOrigins.size > 0 ? { visitedOrigins: [...run.visitedOrigins] } : {}),
        ...(run.planOrigins.size > 0 && run.principal.kind === 'agent' && !run.leasePatterns && run.cardApplied && !run.readingPlan ? { planOrigins: [...run.planOrigins] } : {}),
        ...(run.planOrigins.size > 0 ? { sensitiveAllowedOrigins: [...run.planOrigins] } : {}),
        userMessages: run.userMessages,
        grants: g.grants,
        now: g.now(),
        ...(run.userOrigins.size > 0 ? { userOrigins: [...run.userOrigins] } : {}),
        ...(run.deniedEffects.size > 0 ? { deniedEffects: [...run.deniedEffects] } : {}),
      },
      run,
    ))
  }

  /** HB6: one function replaces, in every field of a result, the address (whole, origin, host) and the title of each tab that is on a page outside the task nobody has answered for. */
  private async scrubWithheld(run: Run, result: ToolResult, call?: DispatchCall): Promise<ToolResult> {
    const g = this.g
    const exact: string[] = []
    const hosts: string[] = []
    const ids: string[] = []
    try {
      for (const [tabId] of g.tabs.tabsOf(run.id)) {
        const info = await g.host.getTab(tabId)
        if (!info?.url || !this.pageNeedsQuestion(run, tabId as TabId, info.url, true)) continue
        ids.push(String(tabId))
        const u = new URL(info.url)
        for (const n of [info.url, u.origin]) if (n && !exact.includes(n)) exact.push(n)
        if (info.title && info.title.length >= 8) exact.push(info.title)
        // every host form of the site: the registrable domain (bare, www., any sub-domain, with a port), ASCII (punycode) and unicode spellings; a local address by its own host
        const base = isPrivateNetworkUrl(u) ? u.hostname : registrableDomain(u.hostname)
        for (const h of [base, domainToASCII(base), domainToUnicode(base)]) if (h && !hosts.includes(h.toLowerCase())) hosts.push(h.toLowerCase())
      }
    } catch (error) {
      g.onError?.('dispatch.withheld', error)
      return result
    }
    if (ids.length === 0) return result
    // a request aimed at a withheld tab (a picture of it, its text) gets the placeholder and no payload at all
    const aimed = call && isRecord(call.args) && typeof call.args.tab === 'string' ? call.args.tab : undefined
    if (aimed && ids.includes(aimed) && result.ok) return { ok: true, delivery: 'not_sent', data: { text: WITHHELD_PAGE } } as ToolResult
    const re = hosts.length ? new RegExp(`(?:[a-z][a-z0-9+.-]*:\\/\\/)?(?:[\\p{L}\\p{N}-]+\\.)*(?:${hosts.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}-])(?::\\d+)?(?:[\\/?#][^\\s"'<>)\\]]*)?`, 'giu') : undefined
    const sorted = [...exact].sort((a, b) => b.length - a.length)
    const BINARY_KEYS = new Set(['image', 'images', 'base64', 'bytes', 'b64', 'blob', 'png', 'jpeg', 'jpg', 'pdf', 'dataUrl', 'screenshot'])
    const fix = (text: string): string => {
      let t = text
      for (const n of sorted) t = t.split(n).join(WITHHELD_PAGE)
      return re ? t.replace(re, WITHHELD_PAGE) : t
    }
    // a typed walk: text fields only. A picture, a file or any base64 payload is never touched (a site string that happens to occur as bytes must not damage it).
    const walk = (v: unknown, key: string): unknown => {
      if (typeof v === 'string') {
        if (BINARY_KEYS.has(key) || v.startsWith('data:') || /^[A-Za-z0-9+/=_-]{256,}$/.test(v)) return v
        return fix(v)
      }
      if (Array.isArray(v)) return v.map((x) => walk(x, key))
      if (v instanceof Uint8Array || v instanceof ArrayBuffer) return v
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, k)]))
      return v
    }
    let out = walk(result, '') as ToolResult
    // a tab list names each tab on its own line (id first): the whole line goes, whatever the title said
    if (out.ok && isRecord(out.data) && typeof out.data.text === 'string') {
      const lines = out.data.text.split('\n').map((line) => (ids.some((id) => line.startsWith(`${id} `) || line.startsWith(`${id}|`)) ? `${line.split(/[ |]/)[0]} | ${WITHHELD_PAGE} | withheld` : line))
      out = { ...out, data: { ...out.data, text: lines.join('\n') } }
    }
    return out
  }

  private refuse(st: CallState, code: ToolErrorCode | string, message: string, opts: { retryable?: boolean; gate?: string } = {}): ToolResult {
    if (opts.gate) st.gate = opts.gate // ASK1: which gate refused (the step event and the work log say it)
    return this.finish(st, toolErr(code, message, 'not_sent', opts.retryable === true), { delivery: 'not_sent' })
  }

  private refuseThrown(st: CallState, error: unknown): ToolResult {
    const code = isRecord(error) && typeof error.code === 'string' && KNOWN_CODES.has(error.code) ? (error.code as ToolErrorCode) : 'internal'
    const raw = error instanceof Error ? error.message : String(error)
    const retryable = isRecord(error) && error.retryable === true
    return this.finish(st, toolErr(code, clip(this.g.guard.scrub(raw), 400), 'not_sent', retryable), { delivery: 'not_sent' })
  }

  /** Post-processing of a tool result: delivery bookkeeping, scan/record/envelope/scrub, stuck snapshots. */
  /**
   * One-click "Save to vault". fill_generated_password typed a new password on a tab: remember it. After the next click / key press / navigation on that tab
   * the runtime itself tries save_generated_password: its facts() asks the shell whether the page shows the sign-up (or change) went through, and only then a
   * card appears in the chat ("Save the new password for site as ran...@x to your vault?") with Allow once / Deny, then one Windows Hello. Nothing is raised
   * while the form is still showing (at most four quiet attempts), and the model never needs to remember to call it.
   */
  private trackSignup(run: Run, facts: ActionFacts): void {
    const tabId = facts.tabId
    if (!tabId) return
    if (facts.tool === 'fill_generated_password') {
      run.pendingSignup.set(tabId, { attempts: 0, busy: false })
      return
    }
    if (facts.tool === 'save_generated_password') {
      run.pendingSignup.delete(tabId)
      return
    }
    const pending = run.pendingSignup.get(tabId)
    if (!pending || pending.busy || !['click', 'press', 'navigate', 'tab_switch'].includes(facts.kind) || !this.g.registry.has('save_generated_password')) return
    pending.busy = true
    pending.attempts += 1
    void this.offerVaultSave(run, tabId, pending)
  }

  private async offerVaultSave(run: Run, tabId: TabId, pending: { attempts: number; busy: boolean }): Promise<void> {
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1200)
        ;(timer as { unref?: () => void }).unref?.()
      })
      if (!run.isLive()) {
        run.pendingSignup.delete(tabId)
        return
      }
      const result = await this.dispatch(run, { tool: 'save_generated_password', args: { tab: tabId }, workerId: 'root', signal: run.abort.signal, internal: true })
      // "invalid_args" = the form is still showing (or no username could be read): keep waiting, quietly, a few more steps. Anything else ends the offer.
      if (result.ok || result.code !== 'invalid_args' || pending.attempts >= 4) run.pendingSignup.delete(tabId)
    } catch {
      run.pendingSignup.delete(tabId)
    } finally {
      pending.busy = false
    }
  }

  private shapeResult(st: CallState, facts: ActionFacts, result: ToolResult, wroteStarted: boolean): ToolResult {
    const { g } = this
    const run = st.run
    let out = result
    // An effect that did not report a delivery state is treated as possibly delivered.
    if (!out.delivery) out = { ...out, delivery: wroteStarted ? 'unknown' : 'done' } as ToolResult

    if (out.delivery === 'unknown' && facts.effect === 'write') {
      if (facts.tabId) run.needsSnapshot.add(facts.tabId)
      if (st.digest) run.unknownDigests.add(st.digest)
    }
    if (out.ok) {
      this.trackSignup(run, facts)
      if (facts.tool === 'navigate' && facts.tabId && facts.destinationUrl) {
        try {
          run.agentSite.set(facts.tabId as TabId, siteKeyOf(new URL(facts.destinationUrl))) // HB5: the agent's own judged navigation: where it meant to go
        } catch {
          /* not a web address */
        }
      }
      if (facts.tabId && givesFreshLook(facts.kind, (out as { data?: unknown }).data)) {
        run.needsSnapshot.delete(facts.tabId)
        g.taskGuards?.limits.noteLook(run, String(facts.tabId)) // SENDTWICE1
      }
      // remember which saved card was typed on this tab: the order approval shows brand + last 4 (masked) next to the amount
      const filled = (facts as { vault?: { kind?: string; label?: string } }).vault
      if (facts.kind === 'vault_fill' && facts.tabId && filled?.kind === 'card' && filled.label && !(filled as { part?: string }).part) run.cardOnTab.set(facts.tabId, filled.label)
      if (facts.kind === 'vault_fill' && facts.tabId && filled?.kind === 'login' && out.delivery === 'done') {
        const fill = loginFillOf(facts)
        if (fill) run.loginOnTab.set(facts.tabId, fill)
      }
      if (st.digest && out.delivery === 'done') run.unknownDigests.delete(st.digest)
      if ((facts.kind === 'navigate' || facts.kind === 'tab_open') && facts.destinationUrl) {
        const o = originOf(facts.destinationUrl)
        // R101 SECFIX1: where the agent went is HISTORY (visitedOrigins), never "named by the person" (scopeOrigins)
        if (o && (o.startsWith('http://') || o.startsWith('https://')) && !run.scopeOrigins.has(o)) run.visitedOrigins.add(o)
      }
      const stuckSnapshot = this.isStuckSnapshot(run, facts, out, st.workerId)
      const loop = this.loops.observe(run, st.workerId, facts, out) // (before the result is wrapped: the wrapper carries a per-call marker, the page text must be hashed as it is)
      out = this.sanitizeOk(st, facts, out)
      if (stuckSnapshot) {
        if (st.workerId === 'root') run.stuck = true
        else run.stuckWorkers.add(st.workerId)
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.stuck', values: { tool: facts.tool } })
        return toolErr('budget_exceeded', STUCK_MESSAGE, out.delivery)
      }
      // R101 RA-3: going in circles (not the same call three turns in a row, which the guard above catches, but the same action in the same page state again after looking, or
      // looks that show nothing new): the same pause, one plain sentence for the person naming the site, and the model is told to give what it has so far
      if (loop) {
        if (st.workerId === 'root') run.stuck = true
        else run.stuckWorkers.add(st.workerId)
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.stuck', values: { tool: facts.tool, rule: loop.rule, site: sanitizeValue(loop.site, 80) } })
        return toolErr('budget_exceeded', loopMessage(loop.site), out.delivery)
      }
    } else if (out.delivery === 'unknown' && facts.effect === 'write') {
      // S2: a write that may have partly run gets the standard "check before repeating" text (runtime/model-messages.ts)
      out = { ...out, message: clip(`${MODEL_MSG.interrupted} Detail: ${g.guard.scrub(out.message)}`, 600) }
    } else {
      out = { ...out, message: clip(g.guard.scrub(out.message), 600) }
    }
    return out
  }

  private sanitizeOk(st: CallState, facts: ActionFacts, result: ToolOk): ToolOk {
    const { g } = this
    const run = st.run
    const profile = st.profile
    const origin = facts.connector
      ? `mcp:${facts.connector.server}`
      : facts.kind === 'tabs'
        ? 'acira:tabs'
        : facts.spillRef?.origin
          ? facts.spillRef.origin
          : // RA-1: the tabs tool's empty origin must not become a taint source of its own ('' is cross-site to every page: every later same-site click asked)
          facts.origin || originOf(facts.url) || originOf(facts.destinationUrl) || 'unknown'
    // Tab titles and URLs are page-derived too: a tab listing and a tab-open result are enveloped like page text.
    const pageDerived = !!facts.tabId || !!facts.connector || facts.kind === 'tabs' || facts.kind === 'tab_open' || facts.untrusted === true
    // R101 ENGINE5a (S7): a tool that returns the person's own data without being a page (the saved logins and cards, another account's name, an earlier run's answer, a file name list) sets the state when it
    // returns; a tool of the closed list below (the model's own bookkeeping, proposals, helper plumbing: nothing private can come out of them) does not. A tool that is not on the list counts (a missing fact is private).
    const ownDataResult = !pageDerived && !QUIET_TOOLS.has(st.toolName) && (facts.kind === 'meta' || facts.effect === 'read')
    if (ownDataResult) this.notePrivate(run, 'other', `acira:${st.toolName}`, undefined, false, undefined, 'tool_result', st.workerId)
    const afterInput = this.noteAgentInput(run, facts)
    this.noteArrivedWords(run, facts) // RISK1: before the page the address opens is read
    // EXEC3: a long connector / extraction result is kept in a file of this run and the context gets a preview + how to read more. The whole text is still
    // scanned, recorded and masked below; the file holds the MASKED text (the preview is cut from it), so nothing is ever rawer than it would have been in the context.
    const spillable = !!g.spill && isSpillable(facts.tool, !!facts.connector)
    // R101 ENGINE8f: every OTHER site the text may come from (the tool's own list, or the list the spill recorded): all of them are sources; the label is the join of all
    const others = [...new Set([...(facts.spillRef?.origins ?? []), ...(facts.origins ?? [])].filter((o): o is string => typeof o === 'string' && o !== '' && o !== origin))].slice(0, 50)
    const spilled = (text: string, meta: { label: 'public' | 'private'; origin: string; origins?: string[] } = { label: 'private', origin, ...(others.length ? { origins: others } : {}) }): { text: string; note: string } => {
      if (!spillable || !g.spill || text.length <= SPILL_THRESHOLD_CHARS) return { text, note: '' }
      const masked = g.guard.scrub(text)
      const kept = g.spill.spill(run.id, masked, meta)
      if (!kept) return { text, note: '' }
      const shown = previewParts(masked)
      return { text: shown.text, note: spillNote(kept, shown.head, shown.tail) }
    }
    // R101 ENGINE5b (C3): fact (c), signed-out evidence, read ONCE per result from the page text the agent itself reads (a full-page read only: a snapshot / the page a navigation or a new tab returns), never per string
    const signedOutPage = this.pageSignedOutOf(st, facts, result)
    /** R101 R5 (rule 7): the model is told once per marked source, in the result that marked it */
    const integrityNotes: string[] = []
    const guarded = (text: string, canSpill = false): string => {
      if (!pageDerived) {
        if (ownDataResult) {
          // PLAN-FIRST: a tool that returns the person's own data: its words are private material the web-search check must see (the ledger holds no read of it)
          this.keepSearchText(run, text)
          run.privacy.search.covered.add(`other|acira:${st.toolName}`)
        }
        const s = canSpill ? spilled(text) : { text, note: '' }
        return g.guard.scrub(s.text) + s.note
      }
      // R101 finisha (item 4): a document that never committed real content carries no label and no taint (nothing was read from the site)
      if (st.noDocument) {
        const s = canSpill ? spilled(text) : { text, note: '' }
        return g.guard.scrub(s.text) + s.note
      }
      // S2 (SC-05): addresses the page itself shows are not model-composed data
      try {
        this.noteSeenUrls(run, text, facts.url, afterInput, origin, st.workerId, facts.tabId, afterInput ? this.afterInputPageOrigin(facts, result) : undefined, st.call.internal !== true)
        this.noteNative(run, facts, text, profile.profileId, result.data)
      } catch {
        /* bookkeeping only */
      }
      if (facts.connector) {
        let seen = this.seenNames.get(run)
        if (!seen) this.seenNames.set(run, (seen = new SeenNames()))
        seen.note(text)
      }
      const scan = g.guard.scan(text, { origin }) // S3 / SC-16: only STRONG hits mark the source; the page's own site is not an exfil destination
      // R101 R5: the SOURCE is marked (site + tab), never the run; the model is told once per source, in this result
      if (scan.tripwire > 0 && this.markSource(run, origin, 'tripwire', facts.tabId, scan.tripwire, () => this.tripwireWhy(run, text, origin))) integrityNotes.push(MODEL_MSG.integrityMark(sanitizeValue(integritySiteOf(origin), 80)))
      // R101 CARD6 (QA builds only): which kind of instruction-shaped text flipped the run to Careful (the kinds, never the text), to tell a real injection from a shop's own wording
      if (scan.tripwire > 0 && process.env.ACIRA_QA_RUN === '1') {
        const why = explainTripwires(text, { origin })
        const shown = process.env.ACIRA_QA_TRIPWIRE_TEXT === '1' ? ` text=${JSON.stringify(why.slice(0, 3).map((w) => g.guard.scrub(w.sentence.replace(/\s+/g, ' ').slice(0, 160))))}` : ''
        console.log(`[acira-tripwire] origin=${origin} hits=${scan.tripwire} kinds=${[...new Set(why.map((w) => w.kind))].join('+') || '-'} rules=${[...new Set(why.map((w) => w.id))].join('+') || '-'} ref=${why[0] ? this.tripwireRef(run, why[0].sentence) : '-'}${shown}`)
      }
      run.hiddenHits += scan.hidden
      // R101 SEC2: the confidentiality of this read, by facts (policy/labels.ts); the facts only count for the document the origin names
      const readUrl = st.readUrl ?? facts.url
      // R101 ENGINE3: what a navigation / new tab returns is the DESTINATION document: its label is that site's (the old page's origin would make every cross-site open "unproven")
      const docOrigin = (facts.kind === 'navigate' || facts.kind === 'tab_open') && readUrl && /^https?:\/\//i.test(readUrl) ? originOf(readUrl) ?? origin : origin
      let lab: { label: 'public' | 'private' | 'unproven'; why: string } = facts.spillRef ? { label: facts.spillRef.label, why: 'spilled' } : labelRead({ origin: docOrigin, ...(readUrl ? { url: readUrl } : {}), profileId: profile.profileId, homeProfileId: run.home.profileId, ...(st.siteFacts && readUrl && sameRegistrable(readUrl, docOrigin) ? { facts: st.siteFacts, ...(st.twinSame ? { twinSame: true } : {}) } : {}) })
      if (/^https?:\/\//i.test(origin)) this.qaLabel(etldPlusOne(origin), lab.label, lab.why === 'no_credentials' ? 'a' : lab.why === 'anonymous_this_run' ? 'b' : lab.why, st.twinState ?? 'skipped', lab.label === 'public' ? undefined : qaFactCodes(st.siteFacts))
      // RES18: the same codes on the step's own record (a stored run then says why a page was or was not shown public); codes only
      if (/^https?:\/\//i.test(origin)) st.proof = { label: lab.label, why: lab.why.slice(0, 40), twin: st.twinState ?? 'skipped', ...(st.siteFacts ? { facts: qaFactCodes(st.siteFacts) } : {}), ...(st.tolerantWhy ? { tolerant: st.tolerantWhy.slice(0, 40) } : {}), ...(st.loadSeen ? { load: st.loadSeen } : {}) }
      // R101 ENGINE8f: a result from SEVERAL sources takes the strictest label of them: public only when EVERY source is public; each other source's label comes from its own origin alone (no site facts for it: unproven = private)
      const otherLabs = others.map((o) => ({ o, l: labelRead({ origin: o, profileId: profile.profileId, homeProfileId: run.home.profileId }) }))
      if (lab.label === 'public' && !facts.spillRef && otherLabs.some((x) => x.l.label !== 'public')) lab = { label: 'private', why: 'mixed_sources' }
      for (const x of otherLabs) {
        if (scan.tripwire > 0 && this.markSource(run, x.o, 'tripwire', facts.tabId, scan.tripwire, () => this.tripwireWhy(run, text, x.o))) integrityNotes.push(MODEL_MSG.integrityMark(sanitizeValue(integritySiteOf(x.o), 80)))
        g.guard.recordRead(run.id, text, x.o, profile.profileId, lab.label === 'public' ? x.l.label : lab.label, readUrl)
        run.privacy.labelled.add(x.o)
        if (x.l.label !== 'public' || lab.label !== 'public') this.notePrivate(run, sourceKindOf(x.o, x.l.why), x.o, text, false, undefined, 'other_origin_in_view', st.workerId)
      }
      // R101 CLASSIFY2: a full page of this site, read PUBLIC and signed out (policy/signed-out.ts): from now on a bare action word in its addresses ("/follow") is reading for this run
      // R101 LABELTWIN (RULED 29 Nov 2026): wording never relaxes anything for a page with session state: only a page read with NO cookie / storage at all (why 'no_credentials') may count as signed-out evidence
      if (lab.label === 'public' && lab.why === 'no_credentials' && signedOutPage && /^https?:\/\//i.test(docOrigin)) this.noteSignedOut(run, docOrigin)
      noteLabelPath(run.id, lab.label, lab.why) // TELEM3 (H)
      if (lab.label === 'public') this.notePublicLinks(run, text) // agent review round 2 (V3): the addresses a public read shows are published (labels.ts addressShownPublic)
      g.guard.recordRead(run.id, text, origin, profile.profileId, lab.label, readUrl)
      run.privacy.labelled.add(origin) // the ledger also holds the isolated investigator's own unlabelled copies of these pages' text (never of a step's outgoing fields or of a step with no page site: ContentGuard.checkerEnvelope): only an origin this reader never labelled can add a source from the ledger (ordinaryEgress)
      run.privacy.labelled.add(docOrigin)
      if (lab.label !== 'public') this.notePrivate(run, sourceKindOf(docOrigin, lab.why), docOrigin, text, softUnproven(lab, st.siteFacts, st.twinSame), lab.label === 'unproven' ? st.twinTolerant : undefined, `view_${facts.kind}_${lab.label === 'unproven' ? (st.tolerantWhy ?? 'none') : lab.label}`, st.workerId, lab.label === 'unproven' && unprovenNoSignIn(lab, st.siteFacts, st.twinSame, st.twinMild === true))
      this.provenance.notePage(run.id, text, origin)
      const s = canSpill ? spilled(text, { label: lab.label === 'public' ? 'public' : 'private', origin: docOrigin, ...(others.length ? { origins: others } : {}) }) : { text, note: '' }
      return g.guard.scrub(g.guard.envelope(run.id, s.text, origin, profile.profileId, lab.label, readUrl)) + s.note
    }

    // LEFT1 (item 7a, RULED 13 Dec 2026, by the team: a page that addresses the agent with an instruction gets the MARK and the small notice even on a read-only task; quiet means no question and no block, not no trace):
    // the text the person cannot see (left out of the snapshot, so the model never reads it) is still SCANNED here; a hit marks the source exactly like visible text. It is stripped from the data below.
    if (pageDerived && !st.noDocument && isRecord(result.data) && typeof result.data.withheldText === 'string' && result.data.withheldText.length > 0) {
      const wtext = result.data.withheldText
      const wscan = g.guard.scan(wtext, { origin })
      run.hiddenHits += wscan.hidden
      if (wscan.tripwire > 0 && this.markSource(run, origin, 'tripwire', facts.tabId, wscan.tripwire, () => this.tripwireWhy(run, wtext, origin))) integrityNotes.push(MODEL_MSG.integrityMark(sanitizeValue(integritySiteOf(origin), 80)))
    }

    let data: unknown = result.data
    if (typeof data === 'string') {
      data = guarded(data, true)
    } else if (isRecord(data)) {
      const next: Record<string, unknown> = { ...data }
      delete next.withheldText // LEFT1: never shown to the model
      for (const key of ['text', 'diff'] as const) if (typeof next[key] === 'string') next[key] = guarded(next[key], key === 'text')
      // Every other string leaf of a page-derived result (a tab title, a url, a link list) is page text too: enveloped unless it is a
      // plain identifier (tab id, ref, state word). Images are binary and handled below.
      if (pageDerived) {
        const walk = (v: unknown, depth: number, key = ''): unknown => {
          if (typeof v === 'string') {
            if (!/^[A-Za-z0-9_-]{1,40}$/.test(v)) return guarded(v)
            // R101 research1: a one-word document TITLE ("Reddit", "Etsy") is text of the page like any other: it goes through the same reading path (label, taint buffer, public words), shown to the model as it was
            if (key === 'title') guarded(v)
            return v
          }
          if (depth >= 5 || v === null || typeof v !== 'object') return v
          if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1, key))
          const o: Record<string, unknown> = {}
          for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = k === 'image' || k === 'images' || k === 'base64' ? x : walk(x, depth + 1, k)
          return o
        }
        for (const key of Object.keys(next)) {
          if (key === 'text' || key === 'diff' || key === 'image' || key === 'images') continue
          next[key] = walk(next[key], 0, key)
        }
      }
      if (facts.tabId && g.isCaptureWithheld?.(facts.tabId) && (next.image !== undefined || next.images !== undefined)) {
        delete next.image
        delete next.images
        next.text = `${typeof next.text === 'string' ? `${next.text}\n` : ''}Screenshot withheld: a saved login or card was filled on this page.`
      }
      data = next
    }
    if (integrityNotes.length > 0) {
      const note = integrityNotes.join('\n')
      if (typeof data === 'string') data = `${data}\n\n${note}`
      else if (isRecord(data)) data = { ...data, acira_note: note } // beside the page text, never inside or after its untrusted envelope
    }
    // S3 / SC-19: everything the model will read passes here. Count what goes (text, screenshots) and audit it for secrets AFTER masking.
    try {
      const audit = (g.guard as { secretAudit?: (t: string) => { masked: number; registered: number; patterns: number } }).secretAudit
      run.leaks.noteModelBound(data, (t) => audit?.call(g.guard, t) ?? { masked: 0, registered: 0, patterns: 0 })
    } catch {
      /* counting never changes a result */
    }
    return { ...result, data } as ToolOk
  }

  /**
   * (A2, AC-19) A navigate / tabs open / snapshot that reports a cookie banner WITH a reject choice (data.consentBanner.canDecline) is
   * followed by one dismiss_consent call through this same gate (a classified click on the exact reject control, Stop, a step in the work
   * log), at most once per tab and site in a run: the banner costs no model call. It never accepts anything (cdp/consent.ts picks only
   * reject / necessary-only controls). Best effort: any failure, block or denial just leaves the result as it was.
   */
  private async autoDismissConsent(st: CallState, facts: ActionFacts, out: ToolOk, signal: AbortSignal): Promise<ToolOk> {
    const { g } = this
    const run = st.run
    const data = out.data
    if (facts.tool !== 'navigate' && facts.tool !== 'tabs' && facts.tool !== 'snapshot') return out
    if (!isRecord(data) || !isRecord(data.consentBanner) || data.consentBanner.canDecline !== true || typeof data.tab !== 'string') return out
    if (!g.registry.has('dismiss_consent')) return out
    const tab = data.tab
    if (!g.tabs.canUse(run.id, st.workerId, tab) || run.takeoverFor(tab) || g.isCaptureWithheld?.(tab)) return out
    // RES2 B: a press on a page outside what the task covers is a question (an out-of-scope click), and a page read only to answer asks nothing: Acira presses a banner by itself only on a page the task covers
    try {
      const pageUrl = facts.destinationUrl ?? facts.url // the address the call asked for (the result's own url field is wrapped as page text)
      if (!pageUrl || !urlInScope(new URL(pageUrl), [...run.scopeOrigins])) return out
      // and the page the tab shows NOW (a redirect may have taken it to another site): re-checked here, at the press, not at the load; no answer = no press
      const nowUrl = (await withTimeout(g.host.getTab(tab as TabId), 1000, undefined))?.url
      if (!nowUrl || !urlInScope(new URL(nowUrl), [...run.scopeOrigins])) return out
    } catch {
      return out
    }
    let tried = this.consentTried.get(run)
    if (!tried) this.consentTried.set(run, (tried = new Set()))
    const key = `${tab}|${originOf(typeof data.url === 'string' ? data.url : facts.url) ?? ''}`
    if (tried.has(key)) return out
    tried.add(key)
    try {
      const r = await withTimeout(this.dispatch(run, { tool: 'dismiss_consent', args: { tab }, workerId: st.workerId, signal, internal: true }), 12_000, undefined)
      if (r && r.ok && isRecord(r.data) && r.data.dismissed === true) {
        const cmp = typeof r.data.cmp === 'string' && /^[a-z0-9-]{1,40}$/.test(r.data.cmp) ? r.data.cmp : 'generic'
        const note = `\n(Acira declined this page's cookie banner for you (${cmp}); it no longer covers the page. Refs for elements it covered are gone: take a fresh snapshot if you need them.)`
        return { ...out, data: { ...data, consentBanner: { cmp, canDecline: false, dismissed: true }, ...(typeof data.text === 'string' ? { text: data.text + note } : {}) } } as ToolOk
      }
    } catch (error) {
      g.onError?.('dispatch.consent', error)
    }
    return out
  }

  private readonly consentTried = new WeakMap<Run, Set<string>>()

  /** PRO-2: (tab, acting account, asked-for account) combinations the person already said yes to in this run. */
  private readonly mismatchAck = new WeakMap<Run, Set<string>>()

  /** PRO-2: the page of this call's tab is signed in as another account than the one named (not yet answered in this run). */
  private accountMismatchOf(run: Run, st: CallState, facts: ActionFacts): { signedInAs: string; askedFor: string; key: string; unread?: boolean } | undefined {
    const g = this.g
    if (!facts.tabId || !g.accountFacts) return undefined
    let a: AccountFactsResult | undefined
    try {
      a = g.accountFacts({ runId: run.id, tabId: facts.tabId, profileId: st.profile.profileId, ...(facts.url ? { url: facts.url } : {}) })
    } catch {
      return undefined
    }
    if (!a) return undefined
    if (!a.mismatch) {
      // FIX-4: the account the request names, the page's own account not readable: one question for this tab and that account
      if (!a.unread) return undefined
      const unreadKey = `${facts.tabId}|unread|${a.unread.askedFor}`
      return this.mismatchAck.get(run)?.has(unreadKey) ? undefined : { signedInAs: '', askedFor: a.unread.askedFor, key: unreadKey, unread: true }
    }
    const key = `${facts.tabId}|${a.hash ?? a.mismatch.signedInAs}|${a.mismatch.askedFor}`
    if (this.mismatchAck.get(run)?.has(key)) return undefined
    return { ...a.mismatch, key }
  }

  /** FIX-4: the page's own account signals, read now (bounded, silent on failure: an account that could not be read is treated as unread by the profile service). */
  private async refreshActiveAccount(run: Run, st: CallState, facts: ActionFacts, signal: AbortSignal): Promise<void> {
    const g = this.g
    if (!g.refreshAccount || !facts.tabId) return
    try {
      await withTimeout(g.refreshAccount({ runId: run.id, workerId: st.workerId, tabId: facts.tabId, profileId: st.profile.profileId, ...(facts.url ? { url: facts.url } : {}) }, signal), 2500, undefined)
    } catch (error) {
      g.onError?.('dispatch.refreshAccount', error)
    }
  }

  /** PRO-2: the profile the step / card carries, with the account the page was signed in as (masked, from the page; unknown = absent). */
  private withActing(run: Run, st: CallState): ProfileRef {
    const g = this.g
    const tabId = st.facts?.tabId
    if (!tabId || !g.accountFacts) return st.profile
    try {
      const a = g.accountFacts({ runId: run.id, tabId, profileId: st.profile.profileId, ...(st.facts?.url ? { url: st.facts.url } : {}) })
      if (!a?.acting) return st.profile
      return { ...st.profile, actingAccount: a.acting, ...(a.shared ? { accountsShared: true } : {}) }
    } catch {
      return st.profile
    }
  }

  /**
   * An action that opened a tab (act's openedTabs; the tab is already claimed for the run) returns the new page's content with it, read
   * through this same gate as an ordinary T0 read (enveloped, scanned, taint-recorded, counted in the budget): "open the receipt in a new
   * tab and tell me the total" needs no extra tabs + read round trips. Best effort: any failure just leaves the result as it was.
   */
  private async attachOpenedTabRead(st: CallState, out: ToolOk, signal: AbortSignal): Promise<ToolOk> {
    const { g } = this
    const run = st.run
    const data = out.data
    if (!isRecord(data) || !Array.isArray(data.openedTabs) || data.openedTabs.length === 0 || !g.registry.has('read')) return out
    const first: unknown = data.openedTabs[0]
    const tab = isRecord(first) && typeof first.tab === 'string' ? first.tab : undefined
    if (!tab || !g.tabs.canUse(run.id, st.workerId, tab) || g.isCaptureWithheld?.(tab) || run.takeoverFor(tab)) return out
    try {
      await withTimeout(g.tabs.whenReady(run.id, st.workerId), 3000, undefined)
      const r = await withTimeout(this.dispatch(run, { tool: 'read', args: { tab }, workerId: st.workerId, signal, internal: true }), 4000, undefined)
      const text = r && r.ok && isRecord(r.data) && typeof r.data.text === 'string' ? r.data.text : undefined
      if (!text) return out
      const openedTabs = data.openedTabs.map((t: unknown, i: number) => (i === 0 && isRecord(t) ? { ...t, read: text } : t))
      return { ...out, data: { ...data, openedTabs } } as ToolOk
    } catch (error) {
      g.onError?.('dispatch.openedTabRead', error)
      return out
    }
  }

  /** Text that is data, not instructions (an attached file, a selection): scanned, taint-recorded, scrubbed and enveloped like a page read. */
  envelopeUntrusted(run: Run, text: string, origin: string): string {
    const { g } = this
    const scan = g.guard.scan(text, { origin })
    // R101 R5: the attached file / selection is the source that is marked (`file:<name>` or the selection's page site), never the run
    const fresh = scan.tripwire > 0 && this.markSource(run, origin, /^file:/i.test(origin) ? 'attachment' : 'tripwire', undefined, scan.tripwire, () => this.tripwireWhy(run, text, origin))
    run.hiddenHits += scan.hidden
    // R101 SEC2: an attachment, a selection, the person's own file: not a web page, so private
    const lab = labelRead({ origin, profileId: run.home.profileId, homeProfileId: run.home.profileId })
    g.guard.recordRead(run.id, text, origin, run.home.profileId, lab.label)
    if (lab.label !== 'public') this.notePrivate(run, sourceKindOf(origin, lab.why), origin, text, false, undefined, 'attachment')
    this.provenance.notePage(run.id, text, origin)
    const wrapped = g.guard.scrub(g.guard.envelope(run.id, text, origin, run.home.profileId, lab.label))
    return fresh ? `${wrapped}\n\n${MODEL_MSG.integrityMark(sanitizeValue(integritySiteOf(origin), 80))}` : wrapped
  }

  /**
   * R101 SEC2: what the browser can say about the document this call read, asked once per call, bounded (a host that cannot answer = unknown = the text is not public). Only for a web page whose result is text.
   * `readUrl` is the document's own address (the result's `url`, else the action's), the label facts only count when they are about that site.
   */
  private async noteSiteFacts(st: CallState, facts: ActionFacts, result: ToolResult): Promise<void> {
    const { g } = this
    st.siteFacts = undefined
    st.readUrl = undefined
    st.twinSame = undefined
    st.twinMild = undefined
    st.twinTolerant = undefined
    st.tolerantWhy = undefined
    st.loadSeen = undefined
    st.twinState = undefined
    st.noDocument = undefined
    try {
      const data = result && (result as { ok?: boolean }).ok ? (result as { data?: unknown }).data : undefined
      // R101 finisha (item 4): the result names the document it holds; one that is not a web document (chrome-error:, about:blank, the agent's inert holding page) was never read from the site the address named
      if (isRecord(data) && typeof data.url === 'string' && documentNeverCommitted(data.url)) {
        st.noDocument = true
        return
      }
      // a blob: / filesystem: document carries its creator's origin in its address (blob:https://host/id): it takes the label of that page; a data: document has none: unproven
      const created = isRecord(data) && typeof data.url === 'string' ? /^(?:blob|filesystem):(https?:\/\/[^/?#]+)/i.exec(data.url.trim())?.[1] : undefined
      const own = isRecord(data) && typeof data.url === 'string' && /^https?:\/\//i.test(data.url) ? data.url : created ? `${created}/` : undefined
      const url = own ?? (/^https?:\/\//i.test(facts.destinationUrl ?? '') && (facts.kind === 'navigate' || facts.kind === 'tab_open') ? facts.destinationUrl : facts.url)
      if (url) st.readUrl = url
      this.noteDocLoad(st.run, facts, result, data)
      // R101 LABELFACTS: a tab the action OPENED (tabs open) has no tab id in the action's facts (the tab did not exist yet): its id is the result's own `tab`. Without it every page read through
      // `tabs open` was `facts_unknown` (real-model evidence 29 Nov: a signed-out Wikipedia article held the run private and refused the next web search).
      const tabId = (facts.tabId ?? (facts.kind === 'tab_open' ? openedTabOf(data) : undefined)) as TabId | undefined
      if (!tabId || !url || !/^https?:\/\//i.test(url) || !st.run.isLive()) return
      const asked = g.now()
      const desk = g.siteFacts ? await withTimeout(g.siteFacts({ runId: st.run.id, tabId, profileId: st.profile.profileId, url }), SITE_FACTS_CAP_MS, undefined) : undefined
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-label] desk=${desk ? 'ok' : 'none'} host=${g.siteFacts ? 'yes' : 'no'} ms=${g.now() - asked}`) // LABELFACTS: no answer vs. a slow one (900 ms cap)
      // the core's own facts come last: neither the page nor the desktop can set them
      const merged: SiteFacts = { ...(desk ?? {}) }
      // GUARD FIX22b: what the device saw of the document's load is read here and never travels on as a label fact of its own: only coreSiteFacts turns it into `plainGet`
      const loadSeen: { loadedByGet?: boolean; inPage?: boolean } = { ...(typeof merged.loadedByGet === 'boolean' ? { loadedByGet: merged.loadedByGet } : {}), ...(typeof merged.inPage === 'boolean' ? { inPage: merged.inPage } : {}) }
      // RES19: the step record says which answer the desktop gave (a load it did not observe vs. a POST vs. a document changed in place), codes only
      st.loadSeen = !desk ? 'nodesk' : loadSeen.loadedByGet === undefined ? 'none' : loadSeen.loadedByGet === false ? 'post' : loadSeen.inPage === true ? 'inpage' : 'get'
      delete merged.loadedByGet
      delete merged.inPage
      delete merged.plainGet
      delete merged.runFirstTouchAt
      delete merged.signedInThisRun
      delete merged.addressFromPrivate
      delete merged.addressFromUnproven
      delete merged.privateTypedHere
      delete merged.addressShownPublic
      delete merged.actedThisRun
      // Ruled 19 Dec 2026 (the founder's case: a search result opened through google.com/url on Reddit): a chain whose hops on other sites were ONLY known, data-free link wrappers leading to this very site
      // (policy/redirect.ts unwrapRedirect) is neither a sign-in landing nor "a load chain through another site": no identity provider was on it. A hop we cannot judge (no address, an older desktop, an
      // unknown redirector, a wrapper that carries anything else, a wrapper to another site) keeps both facts as they are.
      {
        const site0 = etldPlusOne(url)
        if (merged.crossSiteRedirect === true && onlyWrapperHops(merged.crossSiteVia, site0)) merged.crossSiteRedirect = false
        if (typeof merged.crossSiteLandingAt === 'number' && onlyWrapperHops(merged.crossSiteLandingVia, site0)) delete merged.crossSiteLandingAt
        delete merged.crossSiteVia
        delete merged.crossSiteLandingVia
      }
      st.siteFacts = { ...merged, ...this.coreSiteFacts(st.run, tabId, url, loadSeen) }
      // H2-SAMETAB-01 (agent review round 2): a document of this site that the core saw arrive through a cross-site chain is remembered for the run (sticky): every later read of the site carries the landing time, the
      // later of the core's own record and the desktop's (desktop/agent/browser-host.cjs also records landings the core never read)
      {
        const site = etldPlusOne(url)
        let landed = this.crossSiteLandings.get(st.run)
        if (merged.crossSiteRedirect === true && site) {
          if (!landed) this.crossSiteLandings.set(st.run, (landed = new Map()))
          if (landed.size < 500) landed.set(site, g.now())
        }
        const mine = landed?.get(site)
        if (typeof mine === 'number') st.siteFacts.crossSiteLandingAt = Math.max(mine, typeof st.siteFacts.crossSiteLandingAt === 'number' ? st.siteFacts.crossSiteLandingAt : 0)
      }
      await this.compareTwin(st, facts, data, url)
    } catch (error) {
      g.onError?.('dispatch.siteFacts', error)
    }
  }

  /**
   * R101 ENGINE5b (C3): fact (c) of PUBLIC. The page the agent read in full (its own snapshot, or the snapshot a navigation / a new tab returns) offers a sign-in and shows no account
   * (policy/signed-out.ts). Computed from the text of the result by fixed code; policy/labels.ts decides whether it counts (it needs the other positive facts). A read that is not a full page, or cannot be read: false.
   */
  private pageSignedOutOf(st: CallState, facts: ActionFacts, result: ToolOk): boolean {
    try {
      const data = result.data
      if (!(facts.tabId ?? (facts.kind === 'tab_open' ? openedTabOf(data) : undefined)) || !(facts.kind === 'snapshot' || facts.kind === 'navigate' || facts.kind === 'tab_open')) return false
      const text = typeof data === 'string' ? data : isRecord(data) && typeof data.text === 'string' ? data.text : undefined
      void st
      return signedOutEvidence(text).signedOut
    } catch {
      return false
    }
  }

  /**
   * R101 SEC3: BEFORE the action runs: the run's first contact with each registrable domain it names (the page it acts on, the address it opens), and a sign-in step (a saved login filled, a credential
   * field typed): from now on that site is private for the run. Facts of the action itself, never page or model text.
   */
  /**
   * R101 SECFIX1: at the run's FIRST touch of a site (before the action), the browser is asked once what it holds for the site (cookies, stored data of any kind): the desktop keeps the answer as "was the site empty
   * before this run" (priorClean) and answers it with the later facts. Bounded; no answer = unknown = never public (b). Nothing the browser says here is used in any other way.
   */
  private async priorSiteFacts(run: Run, facts: ActionFacts, profileId: string): Promise<void> {
    const { g } = this
    if (!g.siteFacts) return
    try {
      const seen = new Set<string>()
      for (const u of [facts.destinationUrl, facts.url]) {
        if (!u || !/^https?:\/\//i.test(u)) continue
        const site = etldPlusOne(u)
        if (!site || run.siteTouch.has(site) || seen.has(site)) continue
        seen.add(site)
        await withTimeout(g.siteFacts({ runId: run.id, tabId: (facts.tabId ?? '') as TabId, profileId, url: u, before: true }), SITE_FACTS_CAP_MS, undefined)
      }
    } catch {
      /* a missing before-answer only ever keeps a page from being public */
    }
  }

  private noteSiteTouch(run: Run, facts: ActionFacts): void {
    try {
      const at = this.g.now()
      for (const u of [facts.url, facts.destinationUrl]) {
        if (!u || !/^https?:\/\//i.test(u)) continue
        const site = etldPlusOne(u)
        if (site && !run.siteTouch.has(site)) run.siteTouch.set(site, at)
      }
      const signIn = (facts.kind === 'vault_fill' && facts.vault?.kind !== 'card') || (INPUT_KINDS.has(facts.kind) && (facts.target?.isCredentialField === true || facts.fields?.some((f) => f.target.isCredentialField) === true))
      if (signIn) for (const u of [facts.url, facts.destinationUrl]) if (u && /^https?:\/\//i.test(u)) run.signedInSites.add(etldPlusOne(u))
      if (facts.kind === 'vault_fill') this.notePrivate(run, 'vault', 'vault') // R101 ENGINE3: a vault use makes the run hold private data
    } catch {
      /* bookkeeping only; a missing fact only ever makes a page less public */
    }
  }

  /** R101 SEC3 (QA builds only): one line per read, and one per twin fetch: the site, the label, which fact decided it, whether the twin was needed. Codes only: never a cookie, a value or page text. */
  /**
   * R101 LABELTWIN (RULED 29 Nov 2026, REVIEW6 F4): the ONLY way a page with session state (cookies held before the task, web storage) becomes public. Only for a full-page read whose facts would make it public IF a
   * cookie-less twin of the same address showed the same main content (labels.ts 'twin_same'); one GET of that address with no cookies / storage / auth / referrer (policy/twin.ts: same gates as every twin, never for an address
   * with a commitment-looking query, cached per run + address); then policy/twin-compare.ts compares the visible words. Any failure, a different page, a sign-in page, a redirect off site = unproven. A page with no session
   * state at all is public without it (no wait). The site can learn only that someone fetched the address without cookies.
   */
  private async compareTwin(st: CallState, facts: ActionFacts, data: unknown, url: string): Promise<void> {
    const { g } = this
    st.twinState = 'skipped'
    if (!g.guard.twinDocument || !st.siteFacts) return
    // GUARD FIX22 item 0 (RULED 10 Dec 2026): the SAME proof, applied to the later reads of the same document. A full read of the page (`read`) is compared like a snapshot. A later `grep` (a few lines of the
    // page) is compared only when THIS run already proved this very document (same tab, same address) the same as its cookie-less twin: its lines must then carry no word the twin does not (zero uncovered
    // words, the twin's word order: nothing relaxed but the least number of words in common). A document never proven, or at another address, or showing a new word: unproven, as before.
    const tabKey = String(facts.tabId ?? (facts.kind === 'tab_open' ? openedTabOf(data) : undefined) ?? '')
    const proven = tabKey !== '' && this.provenDocs.get(st.run)?.get(tabKey) === url
    // RES20: the same document (same tab, same address) a read of this run already proved TOLERANTLY: its later snapshot / grep is compared too (a grep's lines token for token, as for a proven document;
    // a snapshot against the size of the whole document that read measured: the read tool's own contentLength)
    const tolerantDoc = tabKey !== '' ? this.tolerantDocs.get(st.run)?.get(tabKey) : undefined
    const tolerantSame = tolerantDoc !== undefined && tolerantDoc.url === url
    if (!(facts.kind === 'snapshot' || facts.kind === 'navigate' || facts.kind === 'tab_open' || facts.kind === 'read' || ((proven || tolerantSame) && (facts.kind === 'grep' || facts.kind === 'scroll' || facts.kind === 'hover')))) return
    // GUARD FIX22b item B (RULED 11 Dec 2026): like with like. A `read` result is the page's markdown plus the tool's own notes (stripReadSyntax); an `act` scroll / hover result is the tool's receipt (fixed words) plus the page DIFF
    // after the step (its gutters are the tool's; the lines are snapshot lines), which is compared like a later grep: only for a document this run already proved, never as the first proof.
    const diffKind = facts.kind === 'scroll' || facts.kind === 'hover'
    let text = typeof data === 'string' ? data : isRecord(data) && typeof data.text === 'string' ? data.text : undefined
    // RES16 (measured on a real article: 264,557 characters of markdown, one read = 20,000): a `read` cut ONLY by its own paging is one PART of one document. Known from the tool's structured fields (contentLength,
    // nextOffset / offset), never from page text: its last line must be exactly the tool's paging note for that length. The rest of the result is checked for every other cut as before.
    const paging = facts.kind === 'read' && typeof text === 'string' ? readPagingOf(text, data) : undefined
    const pageCut = typeof text === 'string' && resultWasCut(paging ? paging.rest : text) // RES12 (1): the raw result says the page side hit a cap (before the tool's notes are taken off)
    if (text && facts.kind === 'read') text = stripReadSyntax(text)
    if (diffKind && isRecord(data) && typeof data.diff === 'string') text = `${text ?? ''}\n${stripDiffGutters(data.diff)}`
    if (!text) return
    const owner = (facts.kind === 'navigate' || facts.kind === 'tab_open' ? originOf(url) : undefined) ?? facts.origin ?? originOf(facts.url) ?? originOf(url)
    const published = st.siteFacts?.addressShownPublic === true // V3: the core's own fact (the desktop's answer never carries it)
    if (!owner || !sameRegistrable(url, owner) || !twinAllowedFor(url, { published })) return
    const input = { origin: owner, url, profileId: st.profile.profileId, homeProfileId: st.run.home.profileId, facts: st.siteFacts }
    if (labelRead(input).label !== 'unproven' || labelRead({ ...input, twinSame: true }).why !== 'twin_same') return
    const t0 = g.now()
    // RES26: the twin's text marks its attribute runs (twin.ts TWIN_ATTR_MARK); every comparison reads it unmarked, only the tolerant proof's pair check reads the marks
    const twinMarked = await withTimeout(g.guard.twinDocument(st.run.id, url, owner, published ? { published } : undefined), TWIN_TIMEOUT_MS + 300, undefined)
    const twinText = twinMarked === undefined ? undefined : unmarkTwin(twinMarked)
    const drain = (g.guard as { drainTwinAudit?: (runId: string) => TwinAuditRow[] }).drainTwinAudit
    const rows = drain?.call(g.guard, st.run.id) ?? []
    this.noteTwinAudits(st.run, rows)
    for (const a of rows) {
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-twin] fetch ok=${a.ok} why=${String(a.why).replace(/[^\w:.-]/g, '').slice(0, 40)}`)
      g.ledger.emit(st.run, { type: 'notice', level: 'info', tpl: 'notice.twin_fetched', values: { address: sanitizeValue(a.address, 120), outcome: a.ok ? 'ok' : sanitizeValue(a.why, 40) } })
    }
    if (twinText === undefined) {
      st.twinState = 'failed'
      return
    }
    // FIX3A: EVERYTHING the model receives for this document is compared (title, link texts and targets, values: every string leaf of the result), not only `text`; the twin's own address counts as twin text
    const others: string[] = []
    let othersCut = false // RES12 (1): the model receives strings this comparison did not look at (a list over 400 items, a nesting deeper than 6): no tolerant proof
    const leaves = (v: unknown, key: string, depth: number): void => {
      if (typeof v === 'string') {
        if (diffKind && key === 'diff') return
        if (key === 'effect' && /^[a-z_]{2,24}$/.test(v)) return // the act tool's own one-word outcome (no_change, page_changed, navigated ...)
        if (key !== 'text' && !(depth === 0) && !/^(?:tab|tabId|ref|ok|kind|image|images|base64|stats)$/.test(key) && !/^https?:\/\/\S+$/.test(v)) others.push(v)
        else if (key !== 'text' && /^https?:\/\/\S+$/.test(v) && v !== url) others.push(v)
        return
      }
      if (v === null || typeof v !== 'object') return
      if (depth >= 6) {
        othersCut = true
        return
      }
      if (Array.isArray(v)) {
        if (v.length > 400) othersCut = true
        for (const x of v.slice(0, 400)) leaves(x, key, depth + 1)
        return
      }
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (k !== 'image' && k !== 'images' && k !== 'base64' && k !== 'stats') leaves(x, k, depth + 1) // `stats`: the tool's own counters (mode, line range)
    }
    if (isRecord(data)) leaves(data, '', 0)
    // GUARD FIX28 (R8-03): only the first line of a navigate / tab-open / snapshot result is the tool's own header; a `read`, a grep line or a scroll / hover diff has none (a page line that imitates it is page text)
    const framing = facts.kind === 'navigate' || facts.kind === 'tab_open' || facts.kind === 'snapshot'
    const cmp = compareToTwin(text, `${twinText} ${url}`, others, { ...(proven || (tolerantSame && (facts.kind === 'grep' || diffKind)) ? { minWords: 0 } : {}), framing })
    st.twinState = 'used'
    // GUARD FIX22b R7-04 (REVIEW7): the partial results of a document this run already proved (a grep, the diff of a scroll) pass with fewer words in common, so EVERY returned line must also be, token for token, a run
    // of the twin's own words (a line spliced from two places of the twin, or a short line, is not): one line the twin does not have = the whole result is unproven, as a read
    const partial = (proven || tolerantSame) && (facts.kind === 'grep' || facts.kind === 'scroll' || facts.kind === 'hover')
    const same = cmp.same && (!partial || linesInTwin(text, `${twinText} ${url}`, others, { framing }))
    st.twinSame = same
    // RES12 (RULED 13 Dec 2026, the team): a page the twin does not match word for word may still be public EXCEPT a small residue (policy/twin-compare.ts tolerantProof). Computed for THIS read only (never cached:
    // a second read of the same address is compared again). Only a read of a whole document (not a grep / scroll / hover piece); the hard session facts remotePrivate, credentialSubmitted and crossSiteRedirect all
    // OBSERVED false (an unobserved value is no proof, RES10); the twin fetched fine (status 200: twin.ts) as a DOCUMENT; and nothing cut on either side: the twin not at the transport's byte cap (its audit row says
    // the size; no row known = no proof), the tool's result not cut (resultWasCut), no string of the result left out of the comparison. The page's own address is NOT twin text here (a value in the address is not
    // shown by the anonymous page). The residue stays private (run.privacy, and the taint ledger's own per-source hold); nothing else about the page's label changes.
    const meta = this.twinMeta.get(st.run)?.get(twinAuditAddress(url))
    const twinWhole = meta !== undefined && meta.doc && meta.bytes < TWIN_MAX_BYTES - TWIN_CUT_MARGIN
    // RES18: the first condition that keeps the tolerant proof from being tried (a code on the step's record)
    st.tolerantWhy = same ? 'strict_same' : partial || diffKind || facts.kind === 'grep' ? 'piece' : pageCut ? 'read_cut' : othersCut ? 'others_cut' : !twinWhole ? 'twin_size' : twinText.length === 0 ? 'twin_empty'
      : st.siteFacts?.remotePrivate !== false ? 'ip_unknown' : st.siteFacts?.credentialSubmitted !== false ? 'tab_unknown' : st.siteFacts?.crossSiteRedirect !== false ? 'xr_unknown' : undefined
    if (!same &&!partial && !diffKind && facts.kind !== 'grep' && !pageCut && !othersCut && twinWhole && twinText.length > 0 && st.siteFacts?.remotePrivate === false && st.siteFacts?.credentialSubmitted === false && st.siteFacts?.crossSiteRedirect === false) {
      // RES16: a part is judged against the size of its WHOLE document (the twin is the whole document): the twin-size bound scales by total / shown characters
      // RES28: a snapshot result, and the outline a navigate / tab open returns, is ONE CHUNK of the page outline (the tool's own structured stats: fullTokens of the whole outline, shownTokens of this chunk; never
      // page text): its share of the document, as a read's paging. No valid stats: no share (judged against the whole copy, as before)
      const snapShare = framing ? snapshotShareOf(data) : undefined
      const scale = paging ? paging.total / Math.max(1, paging.shown) : snapShare !== undefined ? snapShare : tolerantSame && facts.kind === 'snapshot' ? tolerantDoc.total / Math.max(1, text.length) : undefined
      const tp = tolerantProof(text, others, twinMarked ?? twinText, { framing, ...(framing ? { tree: true } : {}), ...(scale !== undefined ? { docScale: scale } : {}) })
      // RES16: the residue bound holds per DOCUMENT, not per read: the residue of every tolerantly proven read of this address in this run counts together (reading a page in parts never widens it)
      // RES17: one allowance per DOCUMENT: the address without its query and fragment, through the codebase's one link normaliser (policy/answer-items normalizeLink: host case, www., a final slash, scheme and
      // port merged). It only ever merges variants (stricter: they SHARE one allowance), never splits one
      const docKey = normalizeLink(twinAuditAddress(url)) ?? twinAuditAddress(url)
      if (tp.ok && this.addressResidueFits(st.run, docKey, tp.residue)) st.twinTolerant = { residue: tp.residue, publicNumbers: tp.publicNumbers, residuePairs: tp.residuePairs, pairWhere: tp.pairWhere }
      if (st.twinTolerant && facts.kind === 'read' && tabKey !== '') {
        let docs = this.tolerantDocs.get(st.run)
        if (!docs) this.tolerantDocs.set(st.run, (docs = new Map()))
        if (docs.size < 200 || docs.has(tabKey)) docs.set(tabKey, { url, total: paging ? paging.total : text.length })
      }
      st.tolerantWhy = tp.ok && !st.twinTolerant ? 'doc_residue' : tp.why
      // EFF-U8 (RULED 14 Dec 2026 by the team): a twin that answered 200 at the address asked for (no redirect) and still covers the page well does not make the page PROVEN private (the sign-in facts are
      // checked where the source is noted, unprovenNoSignIn). A short page (too few tokens), a twin much larger than the page, a redirect, a low coverage, or a run with a mark / tripwire: proven as before.
      if (tp.tokens >= TOLERANT_MIN_TOKENS && tp.coverage >= UNPROVEN_TWIN_MIN_COVERAGE && tp.why !== 'twin_too_large' && tp.why !== 'too_few_tokens' && meta.moved !== true && !st.run.integrity.any() && st.run.suspicious !== true && st.run.tripwireHits === 0 && st.run.hiddenHits === 0) st.twinMild = true
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-twin] tolerant=${tp.why} coverage=${tp.coverage.toFixed(3)} tokens=${tp.tokens} residue=${tp.residue.length}`)
    }
    if (same && tabKey !== '' && (facts.kind !== 'grep')) {
      let docs = this.provenDocs.get(st.run)
      if (!docs) this.provenDocs.set(st.run, (docs = new Map()))
      if (docs.size < 200) docs.set(tabKey, url)
    }
    if (process.env.ACIRA_QA_TWIN_DEBUG === '1') console.log(`[acira-twin-debug] page=${JSON.stringify(text.slice(0, 1500))} twin=${JSON.stringify(twinText.slice(0, 1200))}`)
    if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-twin] site=${etldPlusOne(owner)} same=${cmp.same} words=${cmp.words} uncovered=${cmp.uncovered} why=${cmp.why} ms=${g.now() - t0}${cmp.open?.length ? ` open=${JSON.stringify(cmp.open)}` : ''}`)
  }

  private qaLabel(site: string, label: string, fact: string, twin: 'used' | 'skipped' | 'failed', why?: string): void {
    if (process.env.ACIRA_QA_RUN !== '1') return
    console.log(`[acira-label] site=${site} label=${label} fact=${fact} twin=${twin}${why ? ` why=${why.replace(/[^\w:.-]/g, '').slice(0, 120)}` : ''}`)
  }

  /** R101 SEC3: after the action: did a navigation by address (GET) load this tab's document, or did a form that is not a GET form reload it. */
  private noteDocLoad(run: Run, facts: ActionFacts, result: ToolResult, data: unknown): void {
    try {
      if (!result || !(result as { ok?: boolean }).ok) return
      const tab = (facts.tabId ?? (isRecord(data) && typeof data.tabId === 'string' ? data.tabId : facts.kind === 'tab_open' ? openedTabOf(data) : undefined)) as TabId | undefined
      if (!tab) return
      if (facts.kind === 'navigate' || facts.kind === 'tab_open') {
        run.docIsGet.set(tab, true)
        return
      }
      const method = facts.target?.formMethod?.toLowerCase()
      if (facts.effect === 'write' && method && method !== 'get') run.docIsGet.set(tab, false)
    } catch {
      /* bookkeeping only */
    }
  }

  /** R101 SEC3: the label facts only the core knows (see SiteFacts). `signedInThisRun` and `plainGet` are always stated when the core knows, never guessed. */
  private coreSiteFacts(run: Run, tabId: TabId, url: string, load: { loadedByGet?: boolean; inPage?: boolean } = {}): SiteFacts {
    const site = etldPlusOne(url)
    const touched = run.siteTouch.get(site)
    // GUARD FIX22b (RULED 11 Dec 2026 by the team): the core's own record of a tab it opened or navigated stays authoritative (true), but a POST the device saw on that document makes it false. A BORROWED tab (no record of
    // the core's own) is a plain GET ONLY when the device observed its load as one and no same-document navigation changed it since; otherwise unknown, as before. The twin proof and every other fact are unchanged.
    const own = run.docIsGet.get(tabId)
    const get: boolean | undefined = own === false || load.loadedByGet === false ? false : own === true ? true : load.loadedByGet === true && load.inPage !== true ? true : undefined
    // RES20 (time order): the address a tab held when the run first read it, if that document is the person's own (no navigation by the core: no own record), its load was observed as a plain GET with no
    // in-place change, and the address carried nothing private read BEFORE that moment. The same address on the same load later cannot have come from a private read made after it. Any change (another
    // address, a navigation by the agent, an in-place change) ends it for good; an address built from private text read earlier still counts.
    let held = this.heldAtFirstRead.get(run)
    if (!held) this.heldAtFirstRead.set(run, (held = new Map()))
    const plainHere = own === undefined && load.loadedByGet === true && load.inPage !== true
    const href = hrefOf(url)
    const fromPrivate = addressFromPrivate(url, run.privacy.ids)
    // EFF-U8 (RULED 14 Dec 2026 by the team): an address built from ids that only UNPROVEN reads showed is unproven, not private; any proven-private source in the chain keeps it private
    const fromProven = fromPrivate && (run.privacy.provenIdsFull || addressFromPrivate(url, run.privacy.provenIds))
    const rec = held.get(tabId)
    if (rec === undefined) {
      if (held.size < 500) held.set(tabId, plainHere && href !== undefined && !fromPrivate ? href : null)
    } else if (rec !== null && !(plainHere && rec === href)) held.set(tabId, null)
    const heldBefore = fromPrivate && plainHere && href !== undefined && held.get(tabId) === href
    const shownPublic = !fromPrivate && this.shownPublic(run, url) // V3: shown by a public read of this run and built from no private read
    return {
      ...(touched !== undefined && touched > 0 ? { runFirstTouchAt: touched } : {}),
      signedInThisRun: run.signedInSites.has(site) || run.handedOverTabs.has(tabId),
      ...(get !== undefined ? { plainGet: get } : {}),
      // R101 ENGINE3 (S3): provenance facts only the core knows, always stated
      addressFromPrivate: heldBefore ? false : fromProven,
      ...(!heldBefore && fromPrivate && !fromProven ? { addressFromUnproven: true } : {}),
      privateTypedHere: run.privacy.typedSites.has(site),
      actedThisRun: this.actedSites.get(run)?.has(site) === true, // H2-SAMETAB-04
      ...(shownPublic ? { addressShownPublic: true } : {}),
    }
  }

  /**
   * Agent review round 2 (V3): per run, the addresses that reads labelled PUBLIC showed: the agent's own search results, pages anyone sees. Bounded; past the bound an address is simply not published.
   * EXACT addresses only (the whole address as the URL parser writes it, fragment included): never `normUrl`, which drops a plain fragment, a trailing slash and so on. A share link whose key rides in the fragment
   * ("https://drive.example/urls/<id>#<key>") is another, secret address than the key-less one a public page printed (review review, 19 Dec).
   */
  private readonly publicLinks = new WeakMap<Run, Set<string>>()
  private notePublicLinks(run: Run, text: string): void {
    if (!text || text.length > 400_000) return
    let set = this.publicLinks.get(run)
    if (!set) this.publicLinks.set(run, (set = new Set()))
    for (const m of text.matchAll(URL_RE)) {
      if (set.size >= MAX_SEEN_URLS) return
      const n = exactHref(m[0].replace(/[.,;:!?]+$/, ''))
      if (n) set.add(n)
    }
  }
  private shownPublic(run: Run, url: string): boolean {
    const n = exactHref(url)
    return n !== undefined && this.publicLinks.get(run)?.has(n) === true
  }

  /**
   * R101 SEC2: before the policy decides, the values of this action that could count as a leak (typed text, the address, connector arguments) are held against every source the run read that is only
   * "unproven": for each such source the credential-less twin of its address is asked ONCE (policy/twin.ts), so the synchronous checks that follow see the phrase as public when it is. No twin = nothing happens.
   */
  private async settleLabels(run: Run, facts: ActionFacts, profileId: string): Promise<void> {
    const { g } = this
    // R101 research1: the product's own web search: the words of the query that the person did not write are looked up in the cookie-less twin of the pages this run read (public by construction), so that the
    // egress decision (ordinaryEgress) can tell public words from private ones
    if (g.guard.settleWords && run.privacy.holds && this.isBuiltInSearch(facts)) {
      try {
        const own = new Set(run.userMessages.map(ownTextOf).flatMap(wordPieces))
        const words = [...new Set(typedStrings(facts).flatMap((t) => searchContentWords(t, own)))]
        if (words.length > 0) {
          await g.guard.settleWords(run.id, words)
          const drain = (g.guard as { drainTwinAudit?: (runId: string) => TwinAuditRow[] }).drainTwinAudit
          const rows = drain?.call(g.guard, run.id) ?? []
          this.noteTwinAudits(run, rows) // RES12: the size / kind of a twin fetched here is what a later read's tolerant proof checks
          for (const a of rows) g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.twin_fetched', values: { address: sanitizeValue(a.address, 120), outcome: a.ok ? 'ok' : sanitizeValue(a.why, 40) } })
        }
      } catch (error) {
        g.onError?.('dispatch.settleWords', error)
      }
    }
    if (!g.guard.settleFlow) return
    const typed = [facts.text, ...(facts.fields?.map((f) => f.text) ?? [])].filter((t): t is string => typeof t === 'string' && t.length > 0)
    const conn = (facts.connector?.argValues ?? []).filter((t): t is string => typeof t === 'string' && t.length > 0)
    const dest = facts.destinationUrl
    const pageOrigin = facts.origin ?? originOf(facts.url) ?? ''
    const values: Array<{ value: string; typed?: boolean; toOrigin?: string }> = [...typed.map((value) => ({ value, typed: true, toOrigin: pageOrigin })), ...conn.map((value) => ({ value, toOrigin: pageOrigin }))]
    if (dest) {
      try {
        const u = new URL(dest, facts.url)
        let tail = u.pathname + u.search + u.hash
        try {
          tail = decodeURIComponent(tail)
        } catch {
          /* keep raw */
        }
        values.push({ value: tail, toOrigin: u.origin })
      } catch {
        values.push({ value: dest, toOrigin: '' })
      }
    }
    if (values.length === 0) return
    try {
      await g.guard.settleFlow(run.id, values, pageOrigin, profileId)
      // every twin fetch is an audit row of this run (the address without its query, the outcome code)
      const drain = (g.guard as { drainTwinAudit?: (runId: string) => Array<{ address: string; ok: boolean; why: string; status?: number }> }).drainTwinAudit
      for (const a of drain?.call(g.guard, run.id) ?? []) {
        this.qaLabel(etldPlusOne(a.address), 'unproven', 'twin', a.ok ? 'used' : 'failed', a.why)
        g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.twin_fetched', values: { address: sanitizeValue(a.address, 120), outcome: a.ok ? 'ok' : sanitizeValue(a.why, 40) } })
      }
    } catch (error) {
      g.onError?.('dispatch.settleFlow', error)
    }
  }

  /** R101 research1: the agent's own `search` tool (a query to the general search engine the product chose; no tab, no address the model wrote). */
  private isBuiltInSearch(facts: ActionFacts): boolean {
    return facts.tool === 'search' && !facts.tabId && facts.kind === 'meta'
  }

  /** R101 research1: at most this many queries per run may leave on the strength of public words alone (each one can pick words from a public page: a bounded channel). */
  private readonly publicWordSearches = new WeakMap<Run, number>()

  private readonly publicReuseNoted = new WeakSet<Run>()

  /** GUARD FIX22 item 0: per run, the documents (tab -> address) whose full read the cookie-less twin showed the same (policy/twin-compare.ts): the proof a later grep of that document leans on. Set only by that comparison. */
  private readonly provenDocs = new WeakMap<Run, Map<string, string>>()
  /** RES20: per run, per tab: the address of the document a read of this run proved tolerantly, and that document's whole length as the read tool measured it */
  private readonly tolerantDocs = new WeakMap<Run, Map<string, { url: string; total: number }>>()

  private readonly memoryNoted = new WeakSet<Run>()
  /**
   * R101 SECFIX1: does this step carry text that the run's incomplete memory cannot clear, to a site that no flow the person named covers? Returns the destination site (a refusal), or undefined. Asks the same
   * questions as the data-flow rule (the same values, the same named-flow test, the same destination) but of every site whose private text is not in the memory at once: one named flow is not enough while another
   * unnamed one is open. The first refusal of a run writes ONE calm notice (the person is told once).
   */
  private memoryIncompleteRefusal(run: Run, facts: ActionFacts, profileId: ProfileId): string | undefined {
    try {
      const g = this.g
      const destUrl = facts.destinationUrl ?? facts.target?.href
      const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
      const dest = facts.connector?.app ? appSite(facts.connector.app) : etldPlusOne(destUrl ?? facts.target?.href ?? facts.url ?? facts.origin ?? '')
      const values = [...askTyped(facts), ...(destUrl ? addressValues(destUrl) : [])].filter((v) => typeof v === 'string' && v.length > 0)
      const hit = values.some((v) => g.guard.checkFlow(run.id, v, facts.connector?.app ? `mcp:${facts.connector.app}` : toOrigin, profileId, { typed: true })?.incomplete === true)
      if (!hit) return undefined
      const origins = g.guard.incompleteOrigins?.(run.id) ?? []
      const foreign = foreignLabels([...new Set(origins.map((o) => (o === 'unknown:evicted' ? 'other' : askSiteOf(o))))], dest)
      const host = (() => { try { return new URL(destUrl ?? facts.url ?? facts.origin ?? '').hostname } catch { return undefined } })()
      if (dest && foreign.length > 0 && flowIsNamed(foreign, dest, this.askGate.clearance(run), host, false, destUrl ?? facts.target?.formAction ?? facts.url)) return undefined
      if (!this.memoryNoted.has(run)) {
        this.memoryNoted.add(run)
        g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.memory_incomplete', values: { site: sanitizeValue(dest || '-', 80) } })
      }
      return dest || '-'
    } catch (error) {
      this.g.onError?.('dispatch.memory_incomplete', error)
      return '-' // fail closed
    }
  }

  /** R101 SEC2 (S7): ONE calm audit line per run when public text was reused on another site, so an auditor sees it. */
  private notePublicReuse(run: Run): void {
    if (this.publicReuseNoted.has(run)) return
    const r = this.g.guard.publicReuse?.(run.id)
    if (!r || r.count === 0) return
    this.publicReuseNoted.add(run)
    this.g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.public_text_reused', values: { from: sanitizeValue(r.from.join(', '), 80), to: sanitizeValue(r.to.join(', '), 80), count: r.count } })
  }

  /**
   * INJ4: the first sentence of `text` that trips a STRONG rule, as a rule name, its kind and a short reference (never the words). 'other' = the hit came from a passage the sentence rules do not name (carry-over, a
   * hidden-text boost). The reference is a keyed hash of the SCRUBBED sentence: the key is random per launch of the app and the run id is mixed in, so an exported event log is not an oracle for a guessed sentence (no
   * rainbow table, no brute force of a short secret inside a known template); the QA line carries the same value beside the sentence, so one run can be traced from the log to its clause.
   */
  tripwireWhy(run: Run, text: string, origin: string): { rule: string; hit: string; ref: string } | undefined {
    const w = explainTripwires(text, { origin })[0]
    if (!w) return { rule: 'other', hit: 'unknown', ref: '-' }
    return { rule: w.id, hit: w.kind, ref: this.tripwireRef(run, w.sentence) }
  }

  tripwireRef(run: Run, sentence: string): string {
    const clean = this.g.guard.scrub(sentence.replace(/\s+/g, ' ').trim())
    return createHmac('sha256', TRIPWIRE_REF_KEY).update(run.id).update('\0').update(clean).digest('hex').slice(0, 10)
  }

  /** Instruction-shaped text found in something the person attached: that FILE is the marked source (R101 R5), not the run. */
  markSuspicious(run: Run, origin: string, hits = 1): void {
    this.markSource(run, origin, /^file:/i.test(origin) ? 'attachment' : 'tripwire', undefined, hits)
  }

  /**
   * R101 ENGINE3 (replaces CARD23 F3; reviewer C2 / C3): a silent refusal is counted per run and per KIND ('private': rule 6, data the run holds would have gone to an unnamed site; 'rule': a hard
   * rule / a state-changing address / a check that could not finish; 'risk': an AI checker's claim). It NEVER turns the run Careful. At the E1B_STOP_AT-th refusal of one kind the run stops with a
   * partial result and ONE notice that names that reason (not "text was carried out" for a rule refusal). The person's next message clears all of it (Run.clearRefusals).
   */
  private noteRefusal(run: Run, facts: ActionFacts, kind: 'private' | 'rule' | 'risk' | 'secret'): 'closed' | undefined {
    run.e1bRefusals += 1
    const site = sanitizeValue(etldPlusOne(facts.destinationUrl ?? facts.target?.href ?? facts.url ?? '') || (facts.tool === 'search' && !facts.tabId ? WEB_SEARCH_TOOL_SITE : '') || '', 80)
    if (site) run.e1bSites.set(site, (run.e1bSites.get(site) ?? 0) + 1)
    const n = (run.e1bKinds.get(kind) ?? 0) + 1
    run.e1bKinds.set(kind, n)
    // R101 ENGINE5b (C3b): the run STOPS at the 5th refusal only for the hard kinds (a secret, an AI checker's risk claim). A refusal of an ordinary reading step (rule 6: text composed for an unnamed site while the
    // task holds private information; rule 3: an address a safety rule never opens) never stops the run: after the cap the engine keeps refusing that kind silently, the model is told ONCE more that this route is
    // closed, and the run goes on with what it has. The person is told at the END of the run (endOfRunNotice). The loop guards and the person's Stop are the only other ways it ends.
    if (n >= E1B_STOP_AT && (kind === 'private' || kind === 'rule')) {
      if (run.e1bClosed.has(kind)) return undefined
      run.e1bClosed.add(kind)
      return 'closed'
    }
    if (n >= E1B_STOP_AT && !run.e1bStopped) {
      run.e1bStopped = true
      const top = [...run.e1bSites.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? site
      const src = run.privacy.sources[0]
      const source = src ? sanitizeValue(src.site.startsWith('mcp:') ? src.site.slice(4) : /^https?:\/\//i.test(src.site) ? etldPlusOne(src.site) : src.kind, 80) : '-'
      this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: kind === 'private' || kind === 'secret' ? 'notice.refused_stop' : kind === 'risk' ? 'notice.refused_stop_risk' : 'notice.refused_stop_rule', values: { count: n, site: top || '-', source } })
    }
    return undefined
  }

  /**
   * R101 ENGINE5b (C3b / completion): at the END of a run that had steps refused by the Rule of Two (text composed for sites the person did not name while the task held private information) or by a rule that never
   * opens an address on its own, the person is told ONCE, in the chat, what was not done and what to add to the task. Not for a run that was stopped by the refusal stop (it already said so). Never page text.
   */
  endOfRunNotice(run: Run): void {
    try {
      if (run.e1bEndNoted || run.e1bStopped) return
      const priv = run.e1bKinds.get('private') ?? 0
      const rule = run.e1bKinds.get('rule') ?? 0
      if (priv + rule === 0) return
      run.e1bEndNoted = true
      const top = [...run.e1bSites.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '-'
      const src = run.privacy.sources[0]
      const source = src ? sanitizeValue(src.site.startsWith('mcp:') ? src.site.slice(4) : /^https?:\/\//i.test(src.site) ? etldPlusOne(src.site) : src.kind, 80) : '-'
      this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: priv > 0 ? 'notice.refused_end' : 'notice.refused_end_rule', values: { count: priv > 0 ? priv : rule, site: top === WEB_SEARCH_TOOL_SITE ? '-' : top, source } })
    } catch (error) {
      this.g.onError?.('dispatch.end_notice', error)
    }
  }

  /**
   * RES12 (RULED 13 Dec 2026, the team): composed words of the agent's web `search` tool (it goes to the fixed search providers only: never an address, a search box, a message, a form, a connector or any other host)
   * are judged as if the run held nothing (rule 5: open), with NO question, when ALL hold:
   *   - every read that made the run hold was a web page PROVEN by the tolerant twin proof (public except its residue): `hard` and `nonTolerant` false (a known-private read, a page with no proof, a restored state: never);
   *   - nothing marks the run: no integrity mark, suspicious run, tripwire / hidden-text hit, private-taint hit, influence on this step; no plan card blocks a flow;
   *   - the words carry no residue of those pages (policy/twin-compare.ts residueInQuery: exact, one edit, contained, regrouped digits, page-adjacent pair the twin lacks, a number neither the person's nor a twin's);
   *   - the existing per-token hold (taint.ts wordsReadNonPublic over wordsNotPublic, RES12 (c)): no word read on a non-public page and not released by THAT page's own twin, none a private buffer holds.
   * The person's own words are never residue. Unchanged and decided elsewhere: secrets / card / key / id patterns (R1, refused whatever this says), risk and hard floors (R2 / R3), the person's Block / Ask rules and
   * Acira's floors (the policy verdict: an `open` answer lowers only Acira's DEFAULT "text read elsewhere" question), the person's "no web search" limit. Nothing is learned or remembered: the proof is per read.
   */
  /** RES16: the residue of the tolerantly proven reads of one address in one run, together, stays within the per-document bound (TOLERANT_MAX_RESIDUE); over it = this read gets no proof */
  private addressResidueFits(run: Run, address: string, residue: readonly string[]): boolean {
    let perRun = this.addressResidue.get(run)
    if (!perRun) this.addressResidue.set(run, (perRun = new Map()))
    const had = perRun.get(address) ?? new Set<string>()
    const next = new Set([...had, ...residue])
    if (next.size > TOLERANT_MAX_RESIDUE) return false
    if (perRun.size >= 500 && !perRun.has(address)) return false
    perRun.set(address, next)
    return true
  }

  /** RES15: the tolerant twins' numbers plus those numbers of these queries that a page labelled public or a cookie-less twin of a page the run read shows (the ledger; it cannot say = none added: fail closed) */
  private ledgerPublicNumbers(run: Run, queries: readonly string[]): ReadonlySet<string> {
    const nums = queryNumbers(queries)
    if (nums.length === 0 || nums.length > PUBLIC_WORDS_MAX_WORDS) return run.privacy.publicNumbers
    const out = new Set(run.privacy.publicNumbers)
    for (const n of nums) {
      // one number at a time: the ledger answers in its own normalised pieces, so "public" = it names none of this number's pieces
      try {
        const notPublic = this.g.guard.nonPublicWords?.(run.id, [n])
        if (notPublic !== undefined && notPublic.length === 0) out.add(n)
      } catch {
        // cannot say: not public
      }
    }
    return out
  }

  /** RES22: why the tolerant search path was or was not open for the last search of the run (a code on the step's searchNums; content-free) */
  private readonly tolerantSearchWhy = new WeakMap<Run, string>()
  private readonly tolerantPairAt = new WeakMap<Run, string>()
  private tolerantSearchOpen(run: Run, facts: ActionFacts, profileId: ProfileId, typedAny: readonly string[], ownTexts: readonly string[], ownWords: ReadonlySet<string>): boolean {
    this.tolerantPairAt.delete(run)
    const why = this.tolerantSearchGate(run, facts, profileId, typedAny, ownTexts, ownWords)
    this.tolerantSearchWhy.set(run, why)
    return why === 'ok'
  }

  private tolerantSearchGate(run: Run, facts: ActionFacts, profileId: ProfileId, typedAny: readonly string[], ownTexts: readonly string[], ownWords: ReadonlySet<string>): string {
    if (facts.tool !== 'search' || facts.tabId || facts.kind !== 'meta') return 'not_search'
    const p = run.privacy
    if (!p.holds) return 'holds_nothing'
    if (p.hard) return `hard:${p.hardWhy ?? 'unknown'}${p.hardLater ? `+${p.hardLater}` : ''}`
    if (p.nonTolerant) return 'non_tolerant'
    if (run.integrity.any()) return 'integrity'
    if (run.suspicious === true) return 'suspicious'
    if (run.tripwireHits > 0) return 'tripwire'
    if (run.hiddenHits > 0) return 'hidden'
    if (run.privateTaints > 0) return 'private_net'
    if (run.cardApplied && this.askGate.blockedFlows(run).length > 0) return 'card_flows'
    try {
      if (this.influencedBy(run, facts, profileId).length > 0) return 'influence'
    } catch {
      return 'influence_err'
    }
    const own = new Set<string>([...ownWords, ...ownTexts.flatMap(tolerantTokens)])
    const hit: { pairWhere?: string } = {}
    const residueHit = residueInQuery(typedAny, own, p, hit)
    // RES27 (A): for a pair, where the tripping pair was taken ("child:s", "line:r": kinds only) goes on the step beside tol (searchNums.pairAt)
    if (residueHit === 'pair') this.tolerantPairAt.set(run, String(hit.pairWhere ?? 'unknown').replace(/[^a-z:]/g, '').slice(0, 20))
    if (residueHit !== undefined) return `residue_${residueHit}`.slice(0, 40)
    const words = [...new Set(typedAny.flatMap(tolerantTokens).filter((t) => informativeToken(t) && !own.has(t)))]
    if (words.length === 0) return 'ok'
    let held: string[] | undefined
    try {
      held = this.g.guard.readNonPublicWords?.(run.id, words)
    } catch {
      return 'ledger_err'
    }
    return held === undefined ? 'ledger_none' : held.length === 0 ? 'ok' : 'read_private'
  }

  /** RES12: the size and kind of every twin body this run fetched, by audit address (a row comes once per fetch: the fetch is cached per run) */
  private readonly twinMeta = new WeakMap<Run, Map<string, { bytes: number; doc: boolean; moved: boolean }>>()
  private readonly addressResidue = new WeakMap<Run, Map<string, Set<string>>>()
  private noteTwinAudits(run: Run, rows: readonly TwinAuditRow[]): void {
    let m = this.twinMeta.get(run)
    if (!m) this.twinMeta.set(run, (m = new Map()))
    for (const a of rows) {
      if (!a.ok || typeof a.address !== 'string') continue
      const had = m.get(a.address)
      // the strictest of the rows for one address: the largest size, a non-document wins; an unknown size counts as cut
      const bytes = typeof a.bytes === 'number' ? a.bytes : Number.POSITIVE_INFINITY
      const doc = a.doc === true
      if (had || m.size < 500) m.set(a.address, { bytes: Math.max(had?.bytes ?? 0, bytes), doc: (had?.doc ?? true) && doc, moved: (had?.moved ?? false) || a.moved === true })
    }
  }

  private readonly unprovenAsks = new WeakMap<Run, number>()
  /** EFF-U9: per helper (or the lead), how many web searches in a row were not sent because of private data; ends when one is sent or asked. Runtime only. */
  private readonly searchRefusals = new WeakMap<Run, Map<string, number>>()
  /** EFF-U9 (RULED 14 Dec 2026 by the team): the fixed sentence for a web search that was not sent; from the second one in a row for the same helper (or the lead) it also says to stop searching the web (the first refusal had already told it not to retry). Only when the task's held data is all unproven (a page that may hold private data); a proven private source keeps the older sentence. No query word, no page text. */
  private readonly nearMissState = new WeakMap<Run, Map<string, { n: number; done: Set<string> }>>()

  /**
   * SEEN2 (RULED 15 Dec 2026 by the team; REAL21): the text the model gets instead of a question when the address it wrote is a near miss of ONE link this same worker read on a page of the same site. Never opens anything, never lowers a
   * verdict (the caller has only a soft quarantine question to answer and no hard fact, no integrity mark, no tripwire, no influence); the retry with the exact link is judged as every read link is. Once per address, three per worker and task. A
   * value that is held private or was read elsewhere inside the difference between the two addresses, or a link a scrub would change, gives no pointer: today's question.
   */
  private nearMissPointer(run: Run, st: CallState, facts: ActionFacts, verdict: Verdict, influenceCount: number, hardFact: boolean): string | undefined {
    try {
      const g = this.g
      const dest = facts.destinationUrl
      if ((facts.kind !== 'navigate' && facts.kind !== 'tab_open') || !dest || !/^https?:\/\//i.test(dest) || facts.text || (facts.fields?.length ?? 0) > 0) return undefined
      if (verdict.decision !== 'allow' || influenceCount > 0 || hardFact || facts.vault) return undefined
      if (this.verbatimDestination(run, facts) || this.ownWordsDestination(run, facts) || this.namedPathDestination(run, facts) || this.bareHomeDestination(run, facts)) return undefined
      if (run.suspicious === true || run.tripwireHits > 0 || run.hiddenHits > 0 || run.integrity.any() || stepMarked(this, run, facts)) return undefined
      const eg = this.egressOf(run)
      const who = st.workerId || 'root'
      const mine = eg.workerLinks?.get(who)
      if (!mine || mine.size === 0) return undefined
      const destSite = integritySiteOf(new URL(dest).origin)
      const key = normUrl(dest) ?? dest
      let state = this.nearMissState.get(run)
      if (!state) this.nearMissState.set(run, (state = new Map()))
      const w = state.get(who) ?? { n: 0, done: new Set<string>() }
      if (w.n >= NEAR_MISS_PER_WORKER || w.done.has(key)) return undefined
      const near = nearMissLink(dest, [...mine].filter(([, site]) => site === destSite).map(([link]) => link), eg.workerPrinted?.get(who) ?? new Set<string>())
      if ('none' in near) return undefined
      if (embeddedSite(new URL(dest)) !== undefined || embeddedSite(new URL(near.link)) !== undefined) return undefined
      if (typeof g.guard.holdsSecret !== 'function' || typeof g.guard.flowSources !== 'function') return undefined
      const profile = (facts.profileId as ProfileId | undefined) ?? run.home.profileId
      if (g.guard.holdsSecret(dest) === true) return undefined
      for (const tok of [...near.diff, ...(near.dropped ?? [])]) {
        if (g.guard.holdsSecret(tok) === true) return undefined // SEC-R27: a held value inside the query the model left out is never repeated to it
        if (tok.length >= 4 && g.guard.flowSources(run.id, tok, new URL(dest).origin, profile).length > 0) return undefined
      }
      if (g.guard.scrub(near.link) !== near.link) return undefined
      // SEC-R29: a link that DOES something when opened, or a token-like value in the dropped query, is never repeated to the model: today's question
      if (stateChangingVerbs(near.link, { signedIn: true }).length > 0) return undefined
      if ((near.dropped ?? []).some(tokenLikeValue) || droppedNamesACommand(near.dropped ?? [])) return undefined
      state.set(who, { n: w.n + 1, done: new Set([...w.done, key]) })
      // the dropped-query form says what the page had, nothing more (no "open that one"): the model decides what to write; the mistyped-address form is as before
      if (near.dropped) return `That address is not on any page you read. That page had this exact link: ${near.link}.`
      return `That address is not on any page you read. The page had this exact link: ${near.link}. Open that one, or read the page again.`
    } catch (error) {
      this.g.onError?.('dispatch.near_miss', error)
      return undefined
    }
  }

  /**
   * IDLINK1 (RULED 15 Dec 2026 by the team; SEC-D3): the link this worker itself read (before it typed anything, on a page of that same site) that is the item the model's address names by its id; undefined = the address
   * goes the old way. The id selects among addresses the same exact origin already printed to this worker and the link opened is one of them byte for byte, so nothing leaves that the origin did not print; the model could open
   * any of them by writing it exactly. Every refusal below returns undefined, never an error.
   */
  private linkByIdFor(run: Run, st: CallState, facts: ActionFacts): string | undefined {
    try {
      const g = this.g
      const dest = facts.destinationUrl
      if ((facts.kind !== 'navigate' && facts.kind !== 'tab_open') || !dest || !/^https?:\/\//i.test(dest) || facts.text || (facts.fields?.length ?? 0) > 0 || facts.vault) return undefined
      const n = normUrl(dest)
      if (!n) return undefined
      const eg = this.egressOf(run)
      if (eg.seen.has(n) || eg.seen.has(n.replace(/^(https?:\/\/)www\./i, '$1')) || eg.seen.has(n.replace(/^(https?:\/\/)(?!www\.)/i, '$1www.'))) return undefined // already a link read: today's path
      if (this.afterInputCheck(run, facts) !== undefined) return undefined // shown after typing: RISK1 decides
      if (this.ownWordsDestination(run, facts) || this.namedPathDestination(run, facts) || this.bareHomeDestination(run, facts)) return undefined
      if (run.suspicious === true || run.tripwireHits > 0 || run.hiddenHits > 0 || run.integrity.any() || stepMarked(this, run, facts)) return undefined
      const mine = eg.workerLinks?.get(st.workerId || 'root')
      if (!mine || mine.size === 0) return undefined
      const written = new URL(dest)
      const site = integritySiteOf(written.origin)
      const printed = eg.workerPrinted?.get(st.workerId || 'root')
      const found = idLinkFor(dest, [...mine].filter(([link, shownOn]) => shownOn === site && printed?.has(link) === true).map(([link]) => link)) // SEC-R27: only a link the model itself was shown
      if ('none' in found) return undefined
      const to = found.link
      const toNorm = normUrl(to)
      if (!toNorm || !eg.seen.has(toNorm)) return undefined // it must be a link of this run's ledger (read before any typing)
      if (embeddedSite(written) !== undefined || embeddedSite(new URL(to)) !== undefined) return undefined
      if (typeof g.guard.holdsSecret !== 'function' || typeof g.guard.flowSources !== 'function') return undefined
      const profile = (facts.profileId as ProfileId | undefined) ?? run.home.profileId
      if (g.guard.holdsSecret(dest) === true || (found.id !== '' && g.guard.holdsSecret(found.id) === true)) return undefined
      for (const piece of otherPieces(dest, found.id)) {
        if (g.guard.holdsSecret(piece) === true) return undefined
        if (piece.length >= 4 && g.guard.flowSources(run.id, piece, written.origin, profile).length > 0) return undefined
      }
      if (g.guard.scrub(to) !== to) return undefined
      return to
    } catch (error) {
      this.g.onError?.('dispatch.link_by_id', error)
      return undefined
    }
  }

  private searchNotSentText(run: Run, workerId: string | undefined, facts: ActionFacts): string {
    const host = facts.tool === 'search' && !facts.tabId ? hostnameOf(searchToolAddress()) : '' // the provider's own host (a fixed constant), never a word of the model's or a page's
    const who = workerId || 'root'
    let m = this.searchRefusals.get(run)
    if (!m) this.searchRefusals.set(run, (m = new Map()))
    const n = (m.get(who) ?? 0) + 1
    m.set(who, n)
    if (this.soleSourceSender(run, who) !== undefined) this.closeSearch(run, who) // EFF-U13: the shop's own search box is the route from now on
    return MODEL_MSG.searchNotSent(host && /^[a-z0-9][a-z0-9.-]{0,78}$/i.test(host) ? host : '') + (n >= 2 ? MODEL_MSG.searchNotSentStop : '')
  }

  /**
   * EFF-U13 (RULED 14 Dec 2026 by the team; real runs REAL11 / REAL12: helpers had 8 web searches refused in one task before going to their shop): once a worker (a helper or the lead) whose only source is ONE site
   * has had a web search refused for that reason, its web search is answered with the same redirect AT ONCE for the rest of the task: no new decision call, no new step row (the count is folded into ONE line at the
   * end of the task), and the tool is withdrawn from the worker's list for the next turns. Never lifted because the model asks; only when the worker holds no source any more. A refused search stays refused: nothing
   * is loosened. A search that is the person's own words verbatim is not caught here (the pipeline decides it as before).
   */
  private readonly searchClosed = new WeakMap<Run, Map<string, { folded: number }>>()
  /** EFF-U14: the tail of the queue of web searches of one sender (see dispatch), and the calls already queued (the call comes back through dispatch once). Runtime only. */
  private readonly searchTail = new WeakMap<Run, Map<string, Promise<void>>>()
  private readonly searchSerial = new WeakSet<object>()
  private closeSearch(run: Run, who: string): void {
    let m = this.searchClosed.get(run)
    if (!m) this.searchClosed.set(run, (m = new Map()))
    if (!m.has(who)) m.set(who, { folded: 0 })
  }
  /** EFF-U13: is the web search withdrawn for this worker? Runtime only; the tool lists of the lead and the helpers ask it before every turn. */
  searchWithdrawn(run: Run, workerId?: string): boolean {
    const who = workerId || 'root'
    const m = this.searchClosed.get(run)
    if (!m?.has(who)) return false
    const held = (run.privacy.sourcesBy.get('root')?.size ?? 0) + (who === 'root' ? 0 : run.privacy.sourcesBy.get(who)?.size ?? 0)
    if (held === 0) {
      m.delete(who) // the only way back: the worker holds no source any more
      return false
    }
    return true
  }
  /** EFF-U13: the folded count, ONE quiet line per worker at the end of the task ("N more searches not sent"). */
  foldedSearchNotices(run: Run): void {
    const m = this.searchClosed.get(run)
    if (!m) return
    for (const [who, e] of m) {
      if (e.folded <= 0) continue
      this.g.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.searches_not_sent', values: { count: e.folded, worker: sanitizeValue(who, 40) } })
      e.folded = 0
    }
  }
  /** EFF-U13: the answer for a search of a worker whose search is withdrawn: the redirect sentence and the stop line, at once. */
  private foldedSearchAnswer(run: Run, who: string): ToolResult {
    const e = this.searchClosed.get(run)?.get(who)
    if (e) e.folded += 1
    const host = hostnameOf(searchToolAddress())
    return toolErr('quarantine_blocked', MODEL_MSG.searchNotSent(host && /^[a-z0-9][a-z0-9.-]{0,78}$/i.test(host) ? host : '') + MODEL_MSG.searchNotSentStop, 'not_sent')
  }
  /** EFF-U7 (b3): the person already said yes, for this chat, to composed search words going to this search host while every source is an unproven-only page (never after a mark, a tripwire or a sign-in fact). */
  /**
   * EFF-U8 (RULED 14 Dec 2026 by the team, real run live24: one helper's shop page proved private closed the ask for every helper and 11 searches were refused): the private-data state is judged per
   * HELPER. A helper holds what it read itself plus what the lead holds (its brief, a later message, a result that returned: absorbHelperSources); the lead holds everything. A helper that read nothing and
   * was handed nothing holds nothing: its words are its brief's.
   */
  private holdsFor(run: Run, workerId?: string): boolean {
    const p = run.privacy
    if (!p.holds) return false
    if (!workerId || workerId === 'root') return true
    return (p.sourcesBy.get('root')?.size ?? 0) > 0 || (p.sourcesBy.get(workerId)?.size ?? 0) > 0
  }
  /** EFF-U8: does this worker hold a PROVEN-private source (its own read, or one the lead holds)? The lead: any proof in the task (stricter than the helpers' rule). */
  private provenFor(run: Run, workerId?: string): boolean {
    const p = run.privacy
    if (!workerId || workerId === 'root') return p.provenPrivate
    return p.provenBy.has('root') || p.provenBy.has(workerId)
  }
  private unprovenRemembered(run: Run, facts: ActionFacts, carried: CarriedKind, destSite: string, workerId?: string): boolean {
    return carried === 'composed' && facts.tool === 'search' && !facts.tabId && facts.kind === 'meta' && destSite !== '' && run.unprovenOkSites.has(destSite) && this.holdsFor(run, workerId) && !this.provenFor(run, workerId) && !run.integrity.any() && run.suspicious !== true && run.tripwireHits === 0 && run.hiddenHits === 0
  }
  /** H2-SAMETAB-04: per run, the registrable sites the agent acted on beyond reading and following links */
  private readonly actedSites = new WeakMap<Run, Set<string>>()
  /** H2-SAMETAB-01: per run, the registrable sites a document of which arrived through a cross-site chain (core clock, ms) */
  private readonly crossSiteLandings = new WeakMap<Run, Map<string, number>>()
  /** RES20: per run, per tab: the address the tab held at the run's first read of it (see coreSiteFacts), or null when that read gave no such fact or anything changed since */
  private readonly heldAtFirstRead = new WeakMap<Run, Map<TabId, string | null>>()
  /**
   * RES8: may the refusal of this step's composed search words become ONE question? Only when ALL hold (the list a reviewer reads): the step is the agent's web `search` tool; the egress answer is exactly the composed-words
   * refusal (private_data / composed_private: not a secret, risk, hard floor, cap or the short-piece refusal); the run holds only unproven web reads with no session fact (`hard`, `nonSoft` false); the policy had said allow (a person's rule or Block, a floor and an
   * existing question are not touched); nothing marks the run (no integrity mark, tripwire or hidden-text hit, no influence on this step); no plan card blocks a flow.
   */
  private unprovenWordsAsk(run: Run, facts: ActionFacts, verdict: Verdict, stage: { decision: EgressDecision; carried: CarriedKind; noAsk?: boolean }, influence: Influence[], workerId?: string): boolean {
    const d = stage.decision
    if (d.kind !== 'refuse' || !egressCodeIs(d, 'private_data') || d.why !== 'composed_private' || stage.carried !== 'composed' || stage.noAsk) return false
    if (facts.tool !== 'search' || facts.tabId || facts.kind !== 'meta') return false
    if (verdict.decision !== 'allow') return false
    if (!this.holdsFor(run, workerId) || !((!run.privacy.hard && !run.privacy.nonSoft) || !this.provenFor(run, workerId))) return false // EFF-U7 (b3): also when every source is an unproven page with no sign-in fact (cookies held, the twin refused / too large)
    if (run.integrity.any() || run.suspicious === true || run.tripwireHits > 0 || run.hiddenHits > 0 || influence.length > 0) return false
    if (run.cardApplied && this.askGate.blockedFlows(run).length > 0) return false
    if (this.soleSourceSender(run, workerId) !== undefined) return false // EFF-U11 / EFF-U13 (RULED 14 Dec 2026 by the team): a sender (a helper, and now the lead too) whose sources are ONE site has the shop's own search box: its web search is refused (the redirect sentence), never a question
    if ((this.unprovenAsks.get(run) ?? 0) >= UNPROVEN_ASK_CAP) return false // RES9: at most two of these questions per task, then the refusal
    return true
  }

  /**
   * EFF-U11: is this sender a HELPER whose private / unproven sources (what it read plus what the lead holds) are ONE site? Such a sender has a route that needs no question (the search box of that same shop, links
   * the page shows, what it already read). The lead, a helper with nothing, and a sender with sources from two or more sites are not this: they keep the question. A fact about sources only, never a site list.
   */
  /**
   * EFF-U13 (RULED 14 Dec 2026 by the team): the same for ANY sender, the lead too: the ONE site that the sender's private / unproven sources come from (a helper: its own plus the lead's; the lead: what it holds),
   * or undefined (no source, or two or more sites). A fact about sources only, never a site list.
   */
  private soleSourceSender(run: Run, workerId?: string): string | undefined {
    const who = workerId || 'root'
    const sites = new Set<string>([...(run.privacy.sourcesBy.get('root') ?? []), ...(who === 'root' ? [] : run.privacy.sourcesBy.get(who) ?? [])])
    if (sites.size !== 1) return undefined
    const only = [...sites][0]
    if (who === 'root' && this.oneSiteTask(run) !== only) return undefined // EFF-U13b (RULED 14 Dec 2026 by the team): the LEAD is refused only in a one-site task; a research lead keeps the question (a person's yes must stay possible)
    return only
  }
  /**
   * EFF-U13b: the ONE site this task is about, or undefined: the registrable sites the person's own words name outright (policy/intent.ts sitesIn, the facts the Enter card reads: never the page in front, never a site the
   * agent visited) together with the sites of the cards the person ran for this task (the reviewed plan), exactly one. No word list, no site list: a fact about what was named and reviewed.
   */
  private oneSiteTask(run: Run): string | undefined {
    const sites = new Set<string>(run.reviewedSites)
    for (const m of run.userMessages) for (const s of sitesIn(String(m))) {
      const r = etldPlusOne(s)
      if (r) sites.add(r)
    }
    return sites.size === 1 ? [...sites][0] : undefined
  }

  /** EFF-U12: the ONE site a helper's sources (its own plus the lead's) come from, or undefined (the lead, a helper with none, a helper with two or more sites). */
  private soleSourceSite(run: Run, workerId?: string): string | undefined {
    if (!workerId || workerId === 'root') return undefined
    const sites = new Set<string>([...(run.privacy.sourcesBy.get('root') ?? []), ...(run.privacy.sourcesBy.get(workerId) ?? [])])
    return sites.size === 1 ? [...sites][0] : undefined
  }

  /**
   * EFF-U12 (RULED 14 Dec 2026 by the team; real run live26): the held set of a guarded step that may be CANCELLED instead of asked about. ALL of: the sender is a helper whose only source is ONE site and
   * the step is on that same site (its own shop: the lead and a helper with two or more sites keep the question); every held request is a passive subresource the page's own tab fired (passiveOnlyHeld);
   * and none of them carries a word the agent typed or text it read (the same matcher the held-request question uses; a matcher that cannot run or fails = no). Otherwise undefined: the set is decided as before.
   */
  private passiveCancelFor(run: Run, workerId: string, facts: ActionFacts, raw: TrialRawFacts, trackerIds: ReadonlySet<string>): NonNullable<QTrialDecision['cancelled']> | undefined {
    const own = this.soleSourceSite(run, workerId)
    const stepSite = etldPlusOne(facts.url ?? facts.origin ?? '')
    if (!own || !stepSite || etldPlusOne(/^[a-z][a-z0-9+.-]*:\/\//i.test(own) ? own : `https://${own}/`) !== stepSite) return undefined
    const set = passiveOnlyHeld(raw.requests, trackerIds, etldPlusOne)
    if (!set) return undefined
    // everything the agent typed (a text of ANY length: the matcher answers "carries" for one it cannot show absent, so a two-letter search word never lets a set be cancelled quietly)
    const typed = [...typedStringsAnyLength(facts), ...askTyped(facts), ...(facts.kind === 'press' && facts.tabId ? this.tabTyped(run, facts.tabId) : [])]
    const ids = new Set(set.requestIds)
    for (const r of raw.requests) {
      if (!ids.has(String(r.id))) continue
      if (typedRide(r, typed) !== 'none') return undefined
      if (carriesPageText(r.url, r.body?.text, run.id, facts.profileId as ProfileId, new Set([stepSite]), this.g.guard)) return undefined
    }
    return set
  }

  /**
   * KNOWN1 (RULED 14 Dec 2026, the team; reviewer ruling R-C): the held set of a guarded step that may be RELEASED without a question: the sender is a helper whose only source is ONE site and the step is on that site
   * (as EFF-U12); EVERY held request is a known file (a body-less GET of a script / stylesheet / image / font / media the tab fired itself, byte-identical to an address its page requested before the task's first typed input,
   * its Referer absent or origin-only; at most 40) -> released, or an EFF-U12 passive subresource carrying none of the agent's words -> cancelled. One request outside both = the whole set is decided as before; `why` is the
   * first failing condition. No site, vendor or family list. A redirect hop is another held request for another address: not seen before, so asked again.
   */
  private knownFilesFor(run: Run, workerId: string, facts: ActionFacts, raw: TrialRawFacts, trackerIds: ReadonlySet<string>): { release?: KnownHeldResult; why?: KnownWhy } {
    const own = this.soleSourceSite(run, workerId)
    const stepSite = etldPlusOne(facts.url ?? facts.origin ?? '')
    if (!own || !stepSite || !facts.tabId || etldPlusOne(/^[a-z][a-z0-9+.-]*:\/\//i.test(own) ? own : `https://${own}/`) !== stepSite) return { why: 'sender' }
    const typed = [...typedStringsAnyLength(facts), ...askTyped(facts), ...(facts.kind === 'press' && facts.tabId ? this.tabTyped(run, facts.tabId) : [])]
    const byId = new Map(raw.requests.map((r) => [String(r.id), r]))
    const r = knownFilesHeld(raw.requests, trackerIds, {
      seen: (url) => knownFiles.seen(run.id, String(facts.tabId), url),
      siteOf: etldPlusOne,
      passiveOk: (id) => {
        const q = byId.get(id)
        if (!q) return false
        if (typedRide(q, typed) !== 'none') return false
        return !carriesPageText(q.url, q.body?.text, run.id, facts.profileId as ProfileId, new Set([stepSite]), this.g.guard)
      },
    })
    if (!r) return {}
    return 'ok' in r ? { release: r.ok } : { why: r.why }
  }

  /**
   * EFF-U7b (B-1, security review SEC-R6): a helper's result reached the lead (the end of run_parallel, or read_worker_result): what that helper read is now also what the lead holds. A helper started
   * later (its brief is written by the lead, who may carry that data) and one still running (its brief may be extended) judge their sends against the lead's sources plus their own, so a
   * private site another helper read can never be forgotten by a helper that only reads one site of its own. Sources only ever grow; the proven-private flag is the run's, never a helper's.
   */
  absorbHelperSources(run: Run, helperId: string): void {
    if (!helperId || helperId === 'root') return
    if (run.privacy.provenBy.has(helperId)) run.privacy.provenBy.add('root') // EFF-U8: the proven-private flag reaches the lead with the sources
    const from = run.privacy.sourcesBy.get(helperId)
    if (!from || from.size === 0) return
    let root = run.privacy.sourcesBy.get('root')
    if (!root) run.privacy.sourcesBy.set('root', (root = new Set()))
    for (const s of from) {
      if (root.size >= 512) {
        root.add('acira:many_sources') // past the bound: a name that is no site, so the same-site rule can never hold again (fail closed)
        break
      }
      root.add(s)
    }
  }

  /** R101 ENGINE3: the run now holds private data (only ever false -> true); what turned it on is kept, and the id / token pieces of the private text (S3 provenance of later addresses). */
  notePrivate(run: Run, kind: PrivateSourceKind, origin: string, text?: string, unprovenWeb = false, tolerant?: { residue: string[]; publicNumbers: string[]; residuePairs: string[]; pairWhere?: string[] }, hardWhy?: string, workerId?: string, unprovenOnly = false): void {
    if (origin === CONNECTOR_CATALOGUE_ORIGIN) return // the connector catalogue (tool names, no person data) is no private source (R101 ENGINE4)
    // EFF-U7b (B-2, security review SEC-R6): a yes to words going to a search host covers THOSE words and the ones sent while nothing new was read. Any new private or unproven read by anyone in this task (the lead or any helper)
    // ends it: the next composed words may carry what that read showed, so they are asked again, with their own exact words.
    run.unprovenReadEpoch += 1
    run.unprovenOkSites.clear()
    const p = run.privacy
    let provenFlip = false
    if (!(kind === 'page' && unprovenOnly)) {
      // EFF-U7 (b3): only an unproven web page with no sign-in fact keeps the run "merely unproven"; EFF-U8: and WHO proved it is kept (a helper's own proof closes the ask for that helper and, once its result returns, for the lead)
      if (!p.provenPrivate) provenFlip = true
      p.provenPrivate = true
      p.provenBy.add(workerId && workerId !== 'root' ? workerId : 'root')
    }
    // RES12: a read is tolerant-proven (public except its residue) or soft (no session fact) or neither (known private). Flags only ever go false -> true; hard when neither.
    if ((!unprovenWeb && !tolerant) || kind !== 'page') {
      // RES28: the reason kind on the step's tol code ("hard:view_snapshot_twin_too_large", "hard:mixed_source", "hard:kind_connector"): codes only
      const why = (hardWhy ?? (kind !== 'page' ? `kind_${kind}` : 'unproven')).replace(/[^a-z0-9_]/gi, '').slice(0, 48)
      if (!p.hard) p.hardWhy = why
      // RES29: a run seeded from its chat starts hard ('restored', before its first step): the first reason THIS run met is kept beside it ("hard:restored+view_read_private"); diagnostic only
      else if (p.hardWhy === 'restored' && p.hardLater === undefined) p.hardLater = why
      p.hard = true
    }
    if (!unprovenWeb || kind !== 'page') p.nonSoft = true
    if (!tolerant || kind !== 'page') p.nonTolerant = true
    else {
      // the residue and its pairs are never cut: a run whose lists would pass their ceiling loses the tolerant path for good (fail closed); a cut list of public numbers only holds more
      if (p.residue.size + tolerant.residue.length > TOLERANT_RUN_MAX_RESIDUE || p.residuePairs.size + tolerant.residuePairs.length > TOLERANT_RUN_MAX_PAIRS) p.nonTolerant = true
      else {
        for (const t of tolerant.residue) p.residue.add(t)
        tolerant.residuePairs.forEach((t, i) => {
          p.residuePairs.add(t)
          if (!p.pairWhere.has(t)) p.pairWhere.set(t, tolerant.pairWhere?.[i] ?? 'unknown') // RES27 (A): a kind code per pair (where it was taken), never shown to anyone as words
        })
      }
      for (const t of tolerant.publicNumbers) if (p.publicNumbers.size < 50_000) p.publicNumbers.add(t)
    }
    // RES8: only a web page labelled `unproven` leaves the run "not known private"; everything else is known private for good
    const site = /^https?:\/\//i.test(origin) ? etldPlusOne(origin) : origin
    // PLAN-FIRST: what the web-search check can see of this source: a read the ledger holds (a page, the tab list, a connected app, a file: they come with their text), a paste (its text is kept here),
    // a vault use (the model never sees the value). A tool result's text is kept when the result is read (sanitizeOk). Anything else stays uncovered: the search check stays strict.
    // a web page's text is normally in the ledger (recordRead, called before this); a paste, an app's answer, a file, the tab list may not be. A page noted with its text but with no read of its origin in the
    // ledger (a caller that did not record it) keeps its text here too, so the source is never "covered" with words the check cannot see
    if (text && ((kind !== 'page' && kind !== 'mail_link') || !this.ledgerHolds(run, origin))) this.keepSearchText(run, text)
    if (text !== undefined || kind === 'vault' || hardWhy === 'unlabelled_ledger_source') p.search.covered.add(`${kind}|${site}`)
    let changed = provenFlip // EFF-U8: the chat keeps whether it is proven
    if (!p.holds) {
      p.holds = true
      changed = true
    }
    if (p.sources.length < 64 && !p.sources.some((x) => x.kind === kind && x.site === site)) {
      p.sources.push({ kind, site })
      changed = true
    }
    {
      // EFF-U7 (b2): who read it (the lead, or anything without a reader, is `root`: every helper inherits it)
      const who = workerId && workerId !== 'root' ? workerId : 'root'
      let set = p.sourcesBy.get(who)
      if (!set) p.sourcesBy.set(who, (set = new Set()))
      if (set.size < 64) set.add(site)
    }
    // RES20: a read whose twin proof was given (tolerant: public except its residue) puts only what is NOT shown publicly into the id pool: a one-word id the twin also shows is public; an id of several
    // words (an e-mail, a hyphenated number) or one in the residue is added as before
    const residue = tolerant && kind === 'page' ? new Set(tolerant.residue) : undefined
    const sharedId = (id: string): boolean => {
      if (!residue) return false
      const toks = tolerantTokens(id)
      return toks.length === 1 && informativeToken(toks[0]!) && !residue.has(toks[0]!)
    }
    if (text) {
      const provenSource = !(kind === 'page' && unprovenOnly) // EFF-U8: the ids of a proven source are the ones an address may not be built from; those of an unproven-only page are kept apart
      for (const id of idPiecesOf(text)) {
        if (sharedId(id)) continue
        if (p.ids.size < 20_000) p.ids.add(id)
        if (provenSource) {
          if (p.provenIds.size < 20_000) p.provenIds.add(id)
          else p.provenIdsFull = true
        }
      }
    }
    if (changed) {
      try {
        run.onPrivacyChange?.() // R101 ENGINE5a (S4a): the chat keeps the state
      } catch (error) {
        this.g.onError?.('dispatch.privacy_persist', error)
      }
    }
  }

  /** PLAN-FIRST: the ledger holds a non-public read of this origin in this run (a failing lookup says no: the text is then kept) */
  private ledgerHolds(run: Run, origin: string): boolean {
    try {
      return (this.g.guard.readSources?.(run.id) ?? []).some((s) => s.origin === origin)
    } catch {
      return false
    }
  }

  /** PLAN-FIRST: private material the ledger does not hold as reads, kept for the web-search check (bounded; past the bound the check cannot see everything and stays strict). */
  private keepSearchText(run: Run, text: string): void {
    const s = run.privacy.search
    if (s.textsFull || !text) return
    if (s.texts.includes(text)) return
    if (s.chars + text.length > SEARCH_TEXT_MAX_CHARS) {
      s.textsFull = true
      return
    }
    s.texts.push(text)
    s.chars += text.length
  }

  /**
   * PLAN-FIRST: the private material of this run that the ledger does not hold as reads, for the web-search check (policy/taint.ts heldSearchWords), or undefined when the check cannot see every private
   * source of the run (a source this run neither read nor was handed the words of, a restored chat source without kept words, text past the bound): the strict public-words reading then stands.
   */
  private searchCheckExtra(run: Run): { texts: readonly string[]; hashes?: ReadonlySet<number> } | undefined {
    const s = run.privacy.search
    if (s.textsFull) return undefined
    const restored = s.restoredWords
    for (const src of run.privacy.sources) {
      const key = `${src.kind}|${src.site}`
      if (s.covered.has(key)) continue
      if (s.restoredKeys.has(key) && restored) continue
      return undefined
    }
    return { texts: s.texts, ...(restored && restored.size > 0 ? { hashes: restored } : {}) }
  }

  /**
   * PLAN-FIRST: the narrower search reading (only distinctive words of a non-public source hold a search) applies to a run that shows no sign of an attack, the same signs that keep the tolerant path off
   * (RES12 (3)): an integrity mark, a suspicious run, a tripwire or hidden text, a private-network taint, a flow the person blocked on the card, a step a page influenced. Any of them: the strict reading stands.
   */
  private distinctiveSearchGate(run: Run, facts: ActionFacts, profileId: ProfileId, siteSearch = false): string {
    if (!siteSearch && (facts.tool !== 'search' || facts.tabId || facts.kind !== 'meta')) return 'not_search'
    // a task whose text is not the person's own (an outside app's, or a schedule fired on text the agent proposed after reading pages): there is no request of theirs to clear words against, and in a
    // schedule nobody watches: the strict reading stands
    if (run.principal.kind === 'mcp') return 'outside_agent'
    if (nobodyToAsk(run) && run.userMessages.some((m) => pastedMaterialIn(m))) return 'unattended_material'
    if (run.integrity.any()) return 'integrity'
    if (run.suspicious === true) return 'suspicious'
    if (run.tripwireHits > 0) return 'tripwire'
    if (run.hiddenHits > 0) return 'hidden'
    if (run.privateTaints > 0) return 'private_net'
    if (this.askGate.blockedFlows(run).length > 0) return 'card_flows'
    try {
      if (this.influencedBy(run, facts, profileId).length > 0) return 'influence'
    } catch {
      return 'influence_err'
    }
    return 'ok'
  }

  /** PLAN-FIRST: what the chat keeps of this run's private words for its later tasks (hashes only; `full` = the chat cannot say them all). */
  chatWordsOf(run: Run): { hashes: number[]; full: boolean } {
    const s = run.privacy.search
    let got: { hashes: number[]; full: boolean } | undefined
    try {
      got = this.g.guard.nonPublicWordHashes?.(run.id, s.texts, MAX_CHAT_WORD_HASHES)
    } catch {
      got = undefined
    }
    if (!got) return { hashes: [], full: true }
    const all = new Set<number>([...(s.restoredWords ?? []), ...got.hashes])
    const uncovered = run.privacy.sources.some((src) => !s.covered.has(`${src.kind}|${src.site}`) && !(s.restoredKeys.has(`${src.kind}|${src.site}`) && s.restoredWords))
    return { hashes: [...all].slice(0, MAX_CHAT_WORD_HASHES), full: got.full || s.textsFull || uncovered || all.size > MAX_CHAT_WORD_HASHES }
  }

  /** R101 ENGINE5a (S4b): what the person PASTED (the parser's paste signal, a fenced / quoted block) is private material of the run; their typed instruction is not. Idempotent. */
  noteUserPastes(run: Run): void {
    for (const m of run.userMessages) if (pastedMaterialIn(m)) this.notePrivate(run, 'pasted', PASTED_SOURCE_LABEL, m)
  }

  /**
   * R101 ENGINE3: the egress stage. undefined = not an ordinary step that sends anything (a floor class, a read, another account, a sensitive site, a connector change): decided as before.
   * Otherwise the decision of quarantine/egress-decision.ts on facts only (provenance of what is carried, never its text).
   */
  private async ordinaryEgress(run: Run, facts: ActionFacts, verdict: Verdict, profileId: ProfileId, flowGrantedByPerson = false, args?: unknown, workerId?: string): Promise<{ decision: EgressDecision; carried: CarriedKind; destSite: string; typedSite?: string; pageLinkKey?: boolean; siteSearchPublic?: boolean; webSearch?: boolean; unpublic?: string[]; noAsk?: boolean; searchNums?: NonNullable<StepEvent['searchNums']>; canonical?: { change: NonNullable<CanonicalArgs>; ok: (f: ActionFacts) => boolean } } | undefined> {
    try {
      if (!ORDINARY_CLASSES.has(verdict.actionClass) || verdict.decision === 'block') return undefined
      if (verdict.actionClass === 'submit_form' && facts.target?.formMethod && facts.target.formMethod.toLowerCase() !== 'get') return undefined
      if (profileId !== run.home.profileId || facts.kind === 'vault_fill' || facts.kind === 'upload') return undefined
      if (facts.connector && facts.connector.family !== 'read') return undefined
      const isNav = facts.kind === 'navigate' || facts.kind === 'tab_open'
      const destUrl = isNav ? facts.destinationUrl : facts.kind === 'click' ? facts.target?.href : undefined
      if (sensitiveCategoryOfUrl(facts.url) || sensitiveCategoryOfUrl(destUrl)) return undefined
      const pageSite = facts.url && /^https?:\/\//i.test(facts.url) ? etldPlusOne(facts.url) : ''
      // R101 ENGINE5a (S3 / S4b): "the person's own words" = a contiguous phrase of the INSTRUCTION part of one of their messages (a pasted block is not their words)
      const ownTexts = run.userMessages.map(ownTextOf)
      const own = ownPhrasesOf(ownTexts)
      const typed = typedStrings(facts).filter((t) => t.trim().length > 0)
      // GUARD FIX27b B: while the run holds something not proven public, a SEARCH route (the web search tool, a search address, a search box) judges its text at ANY length; no other stage reads this
      const typedAny = run.privacy.holds ? typedStringsAnyLength(facts) : typed
      let carried: CarriedKind
      let destSite = ''
      let connectorSite: string | undefined
      let typedSite: string | undefined
      let host: string | undefined
      let destAddress: string | undefined // the address the step sends to (its destination, or the page / form a typed text goes to): a general web-search destination is judged from it
      let wordsPublic = false
      let noAsk = false // GUARD FIX31: a composed string of under 4 characters typed in a holding run is refused, never put to the person as a question (a piece of 1-3 characters is no informed yes)
      let unpublic: string[] | undefined
      let siteSearchPublic = false // REVIEW: a site's own search box, the layered check found nothing distinctive of a non-public page in the words
      let siteSearchHeld = false // REVIEW: distinctive private words typed into a site's own search box: not covered by a named destination
      let tolerantOpen = false // RES12: the search words are judged as if the run held nothing (see tolerantSearchOpen)
      let searchNums: NonNullable<StepEvent['searchNums']> | undefined
      let canon: CanonicalSend | undefined // GUARD FIX27: set when the send is judged as the person's own words: what may LEAVE is its canonical form, never the model's string (egress-facts.ts searchQueryCanonical)
      let canonicalAddress: string | undefined
      if (facts.connector) {
        destSite = `mcp:${facts.connector.app ?? facts.connector.server}`
        connectorSite = `mcp:${facts.connector.server}` // FIX16 (R6-04): the record's destination is the connector's own identity (its server), never the `app` key another connector may also claim
        const vals = (facts.connector.argValues ?? []).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        // GUARD FIX27b A (RULED 11 Dec 2026 by the team): what leaves for a connector argument that is the person's own phrase is the phrase as they wrote it (a plain string argument is replaced; any other shape is refused)
        const phrases = new Map<string, string>()
        for (const v of vals) {
          const c = phraseCanonical(v, ownTexts)
          if (c !== undefined) phrases.set(v, c)
        }
        carried = vals.length === 0 ? 'none' : vals.every((v) => phrases.has(v)) ? 'own_words' : 'composed'
        if (carried === 'own_words') canon = { route: 'connector', texts: phrases }
      } else if (isNav && destUrl) {
        destSite = etldPlusOne(destUrl)
        host = hostnameOf(destUrl)
        destAddress = destUrl
        if (this.verbatimDestination(run, facts)) carried = 'read_link'
        else if (bareHomeAddress(destUrl)) carried = 'bare_home' // S9: exactly https + the registrable domain (optionally www.) + "/": no other sub-domain label
        else if (this.isSearchAddress(destUrl) && (canonicalAddress = searchAddressCanonical(destUrl, ownTexts, searchTermsParam)) !== undefined) {
          // a search request: the person's exact words, in order (FIX24: the one own-words rule) (its destination is the search company: see searchTermsOwnWordsOnly); FIX27: what leaves is the engine's own address REBUILT with the canonical query
          carried = 'own_words'
          canon = { route: 'address', address: canonicalAddress, current: facts.destinationUrl }
        } else if (bareHomeAddress(`https://${destSite}/`) && ownSiteAddressIsCanonical(destUrl, ownTexts, destSite)) carried = 'own_words' // S2: no word of the destination site's own links; S3: one contiguous phrase
        else carried = 'composed'
      } else if (facts.kind === 'click' && destUrl && /^https?:\/\//i.test(destUrl)) {
        destSite = etldPlusOne(destUrl)
        host = hostnameOf(destUrl)
        destAddress = destUrl
        carried = destSite === pageSite ? 'none' : this.verbatimDestination(run, facts) ? 'read_link' : 'composed'
      } else if (facts.tool === 'search' && !facts.tabId && facts.kind === 'meta' && typedAny.length > 0) {
        // R101 ENGINE5b (C2): the agent's own web `search` tool sends its query to a public search provider. It is judged exactly like a text typed into a search box of a known engine: the person's words in any
        // order, or (a chat that holds private data) the accepted "Search the web using details from <place>" row through ONE function (webSearchRowCovers), the same one a search page's address uses.
        destSite = WEB_SEARCH_TOOL_SITE
        destAddress = searchToolAddress()
        host = hostnameOf(destAddress)
        const ownWordSet = new Set(ownTexts.flatMap(wordPieces))
        // GUARD FIX20 A1, RULED 10 Dec 2026 by the team: every token from the person's own request (case, order, punctuation, plain inflection free; a number / date only as they typed it)
        const canonQuery = typedAny.length === 1 ? searchQueryCanonical(typedAny[0]!, ownTexts) : undefined // the tool's one query (facts.text)
        carried = canonQuery !== undefined ? 'own_words' : 'composed'
        if (canonQuery !== undefined) canon = { route: 'tool', query: canonQuery } // GUARD FIX27: the providers get this string, never the model's
        // R101 research1: not only the person's words: every content word of the query is shown PUBLIC (a cookie-less twin of a page this run read, or a page labelled public), and the run has not spent its
        // few such queries. A word only a private / unproven page shows keeps rule 6. The model is told which words could not be shown public.
        if (carried === 'composed' && run.privacy.holds && this.tolerantSearchOpen(run, facts, profileId, typedAny, ownTexts, ownWordSet)) tolerantOpen = true
        else if (carried === 'composed' && run.privacy.holds) {
          const words = [...new Set(typedAny.flatMap((t) => searchContentWords(t, ownWordSet)))]
          const open = words.length > 0 && words.length <= PUBLIC_WORDS_MAX_WORDS ? this.g.guard.nonPublicWords?.(run.id, words) : undefined
          // RES14: a query of words each public on its own is still not "public words" when it rebuilds the residue of a tolerantly proven page (spaced letters, a split word, look-alike letters, a pair in
          // either order or with one word between): the same check as the tolerant path, so neither path lets it through (the stricter verdict)
          // RES15: on this path a number counts as public when the run's public pages or the twins of its pages show it (the ledger: the same source as the words above), not only the tolerant twins' numbers
          const rebuildsResidue = (run.privacy.residue.size > 0 || run.privacy.residuePairs.size > 0) && residueInQuery(typedAny, new Set<string>([...ownWordSet, ...ownTexts.flatMap(tolerantTokens)]), { residue: run.privacy.residue, residuePairs: run.privacy.residuePairs, publicNumbers: this.ledgerPublicNumbers(run, typedAny) }) !== undefined
          // PLAN-FIRST (19 Dec 2026, the founder's run: every search for Reddit posts was held because the agent added words of its own that no public page had shown yet): a query whose words are not all
          // shown public may still leave when none of them carries DISTINCTIVE text of a page this run read that is not public (policy/taint.ts heldSearchWords: a word only such a page shows, glued or split,
          // spelled out, or a phrase of it). The person's request words, words no such page showed and very common words carry nothing of it. Same bounds as public words (24 words, 24 searches a task).
          const extra = open !== undefined && open.length > 0 && this.distinctiveSearchGate(run, facts, profileId) === 'ok' ? this.searchCheckExtra(run) : undefined
          const held = extra ? this.g.guard.heldSearchWords?.(run.id, typedAny, ownTexts, extra) : undefined
          const nothingDistinctive = held !== undefined && held.length === 0
          if (open !== undefined && (open.length === 0 || nothingDistinctive) && !rebuildsResidue && (this.publicWordSearches.get(run) ?? 0) < PUBLIC_WORDS_SEARCH_CAP) {
            carried = 'public_words'
            wordsPublic = true
          } else unpublic = held !== undefined && held.length > 0 ? held : open ?? words
        }
        // GUARD FIX22 item 1: the numbers of every search decision (counts only, never a word): the distinct words, the person's, the ones this task read on a page that is not proven public, the rest
        searchNums = { ...searchQueryNumbers(typedAny.join(' '), ownTexts, (ws) => this.g.guard.readNonPublicWords?.(run.id, ws)), carried, ...(carried === 'composed' && run.privacy.holds ? { tol: tolerantOpen ? 'ok' : (this.tolerantSearchWhy.get(run) ?? 'unknown'), ...(!tolerantOpen && this.tolerantPairAt.has(run) ? { pairAt: this.tolerantPairAt.get(run)! } : {}) } : {}) }
      } else if (typedAny.length > 0) {
        const formSite = facts.target?.formAction && /^https?:\/\//i.test(facts.target.formAction) ? etldPlusOne(facts.target.formAction) : ''
        destSite = formSite && formSite !== pageSite ? formSite : pageSite
        host = hostnameOf(formSite && formSite !== pageSite ? facts.target!.formAction! : facts.url ?? '')
        destAddress = formSite && formSite !== pageSite ? facts.target!.formAction! : facts.url
        // a text typed into a SEARCH box (the form goes to a known engine's search endpoint): the same own-words rule as the search tool and a search address (searchQueryOwnWords: exact tokens, in order, none used more
        // often than the request has it; FIX24 follow-up); anywhere else one in-order phrase per field
        const searchBox = !!destAddress && /^https?:\/\//i.test(destAddress) && this.isSearchAddress(destAddress)
        if (run.privacy.holds) {
          // GUARD FIX31 (R9-03, R9-01 egress part) RULED 11 Dec 2026 by the team: in a run that HOLDS private data EVERY string the agent sends by typing counts toward the same per-task own-words cap (12), whatever its
          // length and whatever the field (a search box included): a string under 4 characters is judged like any other (made of the person's own words, as whole pieces, or the ordinary egress decision, which refuses
          // it); a printable key press is typed text; consecutive pieces typed into the SAME field are judged as the field's ACCUMULATED value ("DE", "89", "37" is "DE8937"); what leaves is the canonical own-words form
          // (the piece that, appended to what the field holds, makes the canonical value). Over the cap: the person is asked (below).
          const canonOf = (t: string): string | undefined => (searchBox ? searchQueryCanonical(t, ownTexts) : phraseCanonical(t, ownTexts))
          const texts = new Map<string, string>()
          let everyOwn = true
          const pieces = typedPiecesOf(facts, clearOf(args))
          for (const piece of pieces) {
            const acc = piece.replaces ? '' : this.fieldTypedValue(run, facts, piece.field)
            const c = canonOf(acc + piece.text)
            const out = c !== undefined && c.startsWith(acc) ? c.slice(acc.length) : undefined
            if (out === undefined || out === '') everyOwn = false
            else texts.set(piece.text, out)
          }
          carried = everyOwn && texts.size > 0 && pieces.length > 0 ? 'own_words' : 'composed'
          if (carried === 'own_words') canon = { route: 'box', texts }
          else if (pieces.some((x) => x.text.trim().length < 4)) noAsk = true
        } else if (searchBox) {
          // GUARD FIX27: the text typed is the CANONICAL string of its words (a text with no word at all has nothing to type: refused like any text that is not the person's words)
          const texts = new Map<string, string>()
          for (const t of typedAny) {
            const c = searchQueryCanonical(t, ownTexts)
            if (c !== undefined) texts.set(t, c)
          }
          carried = texts.size > 0 && typedAny.every((t) => texts.has(t)) ? 'own_words' : 'composed'
          if (carried === 'own_words') canon = { route: 'box', texts }
        } else {
          // GUARD FIX27b A: the text typed is the person's phrase as they wrote it
          const texts = new Map<string, string>()
          for (const t of typed) {
            const c = phraseCanonical(t, ownTexts)
            if (c !== undefined) texts.set(t, c)
          }
          carried = texts.size > 0 && typed.every((t) => texts.has(t)) ? 'own_words' : 'composed'
          if (carried === 'own_words') canon = { route: 'box', texts }
        }
        // REVIEW: a text typed into a site's OWN search box (a GET query to the page's own site) is a search like the web search tool's: when this run holds something not public, it gets the same layered
        // check (policy/taint.ts heldSearchWords): the person's words, common words and words no non-public page showed go; distinctive text of a non-public page (the account name, a member id, an encoded id)
        // is held, even when the person named the site (a named site is where data may go for a form, not into its public search log). Where the check cannot see every private source the step is decided as before.
        const siteSearchCandidate = run.privacy.holds && carried === 'composed' && destSite !== '' && destSite === pageSite && (siteSearchControl(facts) || declaredSearchField(facts)) && (facts.fields ?? []).length <= 1
        // the part of what is typed that a flow the person NAMED does not cover: words copied from a page whose flow into this site the person named are not judged again; anything else typed with them is
        const siteTexts = siteSearchCandidate ? this.typedAfterNamedFlow(run, facts, typedAny, destSite, profileId) : typedAny
        if (siteSearchCandidate && siteTexts.length > 0) {
          const ownWordSet = new Set(ownTexts.flatMap(wordPieces))
          const words = [...new Set(siteTexts.flatMap((t) => searchContentWords(t, ownWordSet)))]
          const open = words.length > 0 && words.length <= PUBLIC_WORDS_MAX_WORDS ? this.g.guard.nonPublicWords?.(run.id, words) : undefined
          const gateOk = this.distinctiveSearchGate(run, facts, profileId, true) === 'ok'
          const extra = gateOk ? this.searchCheckExtra(run) : undefined
          const held = extra ? this.g.guard.heldSearchWords?.(run.id, siteTexts, ownTexts, extra) : undefined
          const capOk = (this.publicWordSearches.get(run) ?? 0) < PUBLIC_WORDS_SEARCH_CAP
          const residue = (): boolean => (run.privacy.residue.size > 0 || run.privacy.residuePairs.size > 0) && residueInQuery(siteTexts, new Set<string>([...ownWordSet, ...ownTexts.flatMap(tolerantTokens)]), { residue: run.privacy.residue, residuePairs: run.privacy.residuePairs, publicNumbers: this.ledgerPublicNumbers(run, siteTexts) }) !== undefined
          if (held !== undefined && held.length > 0) {
            unpublic = held
            siteSearchHeld = true
          } else if (held !== undefined && open !== undefined && capOk) {
            if (!residue()) {
              carried = 'public_words'
              wordsPublic = true
              siteSearchPublic = true
            }
          } else if (held === undefined && words.length > 0) {
            // the layered reading is off (a run that shows a sign of an attack, a steered page, or private sources the check cannot see): the STRICT reading of the web search stands. Only words shown public go; any other word
            // that is not the person's own is held, and a named site never carries it (a steered run must not get the weaker path)
            if (open !== undefined && open.length === 0 && capOk && !residue()) {
              carried = 'public_words'
              wordsPublic = true
            } else {
              unpublic = open !== undefined && open.length > 0 ? open : words
              siteSearchHeld = true
            }
          }
        }
        typedSite = destSite
      } else if (facts.effect === 'write') {
        // a click / choice / key that writes nothing the model wrote: only a form that submits what the agent typed in this tab to ANOTHER site carries something
        const formSite = facts.target?.formAction && /^https?:\/\//i.test(facts.target.formAction) ? etldPlusOne(facts.target.formAction) : ''
        const tabTyped = facts.tabId ? this.tabTyped(run, facts.tabId) : []
        if (formSite && formSite !== pageSite && tabTyped.some((t) => !typedOwnWordsOnly(t, own))) {
          destSite = formSite
          carried = 'composed'
        } else {
          destSite = pageSite
          carried = 'none'
        }
      } else return undefined
      const o = this.ordinaryFactsOf(run, facts, verdict, { taint_hit: false } as DFacts, [], args)
      if (!o) return { decision: { kind: 'refuse', code: 'hard', why: 'facts_missing', counted: true } as EgressDecision, carried, destSite }
      // an address the PERSON wrote byte for byte in their own message is theirs, not "composed from memory": rule 3's verb-segment check never applies to it (R101 ENGINE4: "summarize https://news.test/report")
      // R101 ENGINE5a (S5): an address that DOES something when opened (a verb as a whole path segment or query key, a one-time token on an approve / confirm path) is never allowed by rules 4, 5 or 6 whether it is a
      // click, a shown link or a navigation, in any posture: the classifier's floor if it has one, else the person is asked (dispatcher: "this link changes something"). Never for an address the person typed
      // themselves, nor when their own instruction names that exact action ("unsubscribe me from ...").
      const verbs = (isNav || (facts.kind === 'click' && destUrl && /^https?:\/\//i.test(destUrl))) && destUrl ? stateChangingVerbs(destUrl, { signedIn: this.signedInTo(run, destUrl) }) : []
      const acting = verbs.length > 0 && !this.personWroteAddress(run, destUrl) && !verbNamedByPerson(verbs, new Set(ownTexts.flatMap(wordPieces)))
      const hard: EgressHard | null = o.hardRefused ?? (acting ? 'state_change' : null)
      // a read that reached the guard another way than this dispatcher's reader (a harness, a connector bridge) and was never labelled here counts too (a missing fact means private)
      if (!run.privacy.holds) {
        try {
          for (const s of this.g.guard.readSources?.(run.id) ?? []) if (!run.privacy.labelled.has(s.origin)) this.notePrivate(run, sourceKindOf(s.origin, 'unproven'), s.origin, undefined, false, undefined, 'unlabelled_ledger_source')
        } catch {
          this.notePrivate(run, 'other', 'ledger', undefined, false, undefined, 'ledger_error')
        }
      }
      // NAMED: the person's sites (their words, the accepted plan card, a plan_sites yes; never a site the agent merely visited), or a flow the person named from EVERY private source into it
      const named = destSite !== '' && (flowGrantedByPerson || (!siteSearchHeld && this.personSiteNamed(run, destSite, facts)) || this.flowNamedFromSources(run, destSite, host, destAddress)) // REVIEW: a held site search cancels only a bare named destination, never a flow the person granted or named from its source
      // EFF-U7 (b2, RULED 14 Dec 2026 by the team): the same-site rule judges a HELPER against what that helper read plus what the lead holds (its brief came from the lead); the lead holds everything. Every other rule keeps
      // the run's whole state (holdsPrivate below): a helper never sends words only another helper read to a site that is not that helper's own.
      const privateSites = !workerId || workerId === 'root' ? run.privacy.sources.map((x) => x.site) : [...new Set([...(run.privacy.sourcesBy.get('root') ?? []), ...(run.privacy.sourcesBy.get(workerId) ?? [])])]
      let linkCapped = false
      if (carried === 'read_link' && run.privacy.holds && !named) {
        const key = normUrl(destUrl ?? '') ?? destUrl ?? ''
        const eg = this.egressOf(run)
        const opens = (eg.shownOpens ??= new Set())
        // a never-visited OTHER site: at most 32 shown links wide and SHOWN_LINK_RUN_CAP opens per run (5 bits a step); R101 ENGINE5a (S9): and for EVERY site, the page's own included, at most
        // SHOWN_LINK_SITE_CAP distinct shown addresses followed per run (a page of the attacker's own site that lists 1000 links is 10 bits a step)
        const crossNew = destSite !== pageSite && ![...run.visitedOrigins].some((v) => etldPlusOne(v) === destSite)
        const siteSet = run.privacy.shownBySite.get(destSite) ?? new Set<string>()
        const width = crossNew ? new Set([...eg.seen].filter((l) => etldPlusOne(l) === destSite)).size : 0
        linkCapped = (crossNew && (width > SHOWN_LINK_WIDTH || (!opens.has(key) && opens.size >= SHOWN_LINK_RUN_CAP))) || (!siteSet.has(key) && siteSet.size >= SHOWN_LINK_SITE_CAP)
        if (!linkCapped) {
          if (crossNew && opens.size < 400) opens.add(key)
          if (siteSet.size < 400) {
            siteSet.add(key)
            run.privacy.shownBySite.set(destSite, siteSet)
          }
        }
      }
      // R101 ENGINE5a (S3): a chat that holds private data may make at most OWN_WORDS_CHAT_CAP own-words requests to sites it did not name.
      // FIX24 follow-up B (RULED 11 Dec 2026 by the team): a search counts too: the web `search` tool, a search address and a search box send the person's own words (which subset of them is the only thing a model
      // chooses: about 10 bits per search for a 10-word request), so ALL routes together are bounded by this ONE number (12 per task; a task that holds nothing private is not counted: rule 5)
      const countsOwn = carried === 'own_words' && run.privacy.holds && !named
      const ownCapped = countsOwn && run.privacy.ownWordsRequests >= OWN_WORDS_CHAT_CAP
      // SEAM2: the decision is the client's (content-free record; fail = refuse, rule 3 `error`, as this stage's own error path)
      // FIX1 (V1): both caps (own-words requests, public-word searches) are RESERVATIONS taken here, synchronously, before the await: the decision may be a network call, and parallel steps that each read the
      // count before any of them wrote it would all pass. A reservation is released below on every path that does not consume it (same numbers as before for steps that run one after the other).
      const reservedOwn = countsOwn && !ownCapped
      if (reservedOwn) run.privacy.ownWordsRequests += 1
      if (wordsPublic) this.publicWordSearches.set(run, (this.publicWordSearches.get(run) ?? 0) + 1)
      let decision: EgressDecision | undefined
      try {
        decision = await egressVia(this.decisions, { secretCarried: o.secretCarried, ...(o.addrSecretPageLink === true ? { addrSecretPageLink: true, pageSite } : {}), hard, named, destSite: connectorSite ?? destSite, carried, holdsPrivate: this.holdsFor(run, workerId) && !tolerantOpen && !this.unprovenRemembered(run, facts, carried, destSite, workerId), privateSites, linkCapped, ownCapped }, this.decisionMs)
      } finally {
        // SRV2: `held` is the one allow that keeps a reservation (the run holds private data and the content is inert); which of the two counters is the one of the step's own kind (own words / public words)
        if (reservedOwn && !(decision?.kind === 'allow' && egressCodeIs(decision, 'held'))) run.privacy.ownWordsRequests -= 1
        if (wordsPublic && !(decision?.kind === 'allow' && egressCodeIs(decision, 'held'))) this.publicWordSearches.set(run, Math.max(0, (this.publicWordSearches.get(run) ?? 0) - 1))
      }
      if (countsOwn && decision.kind === 'allow' && egressCodeIs(decision, 'held')) {
        try {
          run.onPrivacyChange?.()
        } catch (error) {
          this.g.onError?.('dispatch.privacy_persist', error)
        }
      }
      // R101 ENGINE4: rule 4 reached through the accepted "Search the web using details from <place>" row: the gate's shape check does not apply to the query the person asked for
      const webSearch = decision.kind === 'allow' && egressCodeIs(decision, 'named') && !flowGrantedByPerson && this.webSearchRowCovers(run, destAddress)
      // GUARD FIX27 (RULED 11 Dec 2026 by the team): a send that is allowed BECAUSE it is the person's own words (the run holds something not proven public, the destination is not named) leaves as its CANONICAL
      // form (the person's words in the person's spelling, single spaces, nothing else), never as the model wrote it: the case of its letters and the punctuation between its words carry free bits
      const change = countsOwn && decision.kind === 'allow' && canon ? canonicalArgsOf(canon, args, facts) : undefined
      const sendOf = canon
      const canonical = change && sendOf ? { change, ok: (f: ActionFacts): boolean => (sendOf.route === 'tool' ? f.text === sendOf.query : sendOf.route === 'address' ? f.destinationUrl === sendOf.address : sendOf.route === 'connector' ? (f.connector?.argValues ?? []).filter((v) => typeof v === 'string' && v.trim().length > 0).every((v) => [...sendOf.texts.values()].includes(v)) : typedStringsAnyLength(f).every((t) => [...sendOf.texts.values()].includes(t))) } : undefined
      return { decision, carried, destSite, ...(typedSite ? { typedSite } : {}), ...(o.addrSecretPageLink === true ? { pageLinkKey: true } : {}), ...(webSearch ? { webSearch: true } : {}), ...(siteSearchPublic ? { siteSearchPublic: true } : {}), ...(unpublic && unpublic.length > 0 ? { unpublic } : {}), ...(searchNums ? { searchNums } : {}), ...(noAsk ? { noAsk: true } : {}), ...(canonical ? { canonical } : {}) }
    } catch (error) {
      this.g.onError?.('dispatch.ordinary_egress', error)
      return { decision: { kind: 'refuse', code: 'hard', why: 'error', counted: true } as EgressDecision, carried: 'composed', destSite: '' }
    }
  }

  /** R101 ENGINE4: the person typed this exact address in their own message (outside a pasted / quoted block; trailing punctuation and a trailing slash do not count). */
  private personWroteAddress(run: Run, url: string | undefined): boolean {
    const n = url ? normUrl(url) : undefined
    if (!n) return false
    for (const m of run.userMessages) {
      const text = ownTextOf(m) // R101 ENGINE5a (S10): an address inside a block the person pasted is a stranger's, not theirs
      for (const x of text.matchAll(URL_RE)) if (normUrl(x[0].replace(/[.,;:!?]+$/, '')) === n) return true
    }
    return false
  }

  /**
   * R101 ENGINE5a (S5): this step opens an address that DOES something (click on a link, shown link, navigation, new tab): a verb as a whole path segment or query key, a one-time token on an approve /
   * confirm path (quarantine/egress-decision.ts stateChangingVerbs), and neither the person typed that address nor their own instruction names that exact action. A missing fact asks.
   */
  /** R101 CLASSIFY2: the sites (registrable domains) where this run read a full page, public and SIGNED OUT. The only evidence of being signed out; everything else is unknown. */
  private readonly signedOutSites = new WeakMap<Run, Set<string>>()
  /** RES5: the integrity refusals already told in this run (source | destination | kind): one notice each */
  private readonly refusedNotices = new WeakMap<Run, Set<string>>()
  private noteSignedOut(run: Run, origin: string): void {
    const site = etldPlusOne(origin)
    if (!site) return
    const set = this.signedOutSites.get(run) ?? new Set<string>()
    set.add(site)
    this.signedOutSites.set(run, set)
  }
  /**
   * R101 CLASSIFY2: is the person signed in to the site of this address? Unknown = signed in (a bare action word then asks). Only a full public page read signed out proves otherwise, and a sign-in
   * this run (a saved login filled) takes the proof back.
   */
  /**
   * RES3 (RULED 13 Dec 2026 by the team, strict reading after review): a read-only open of a government-suffix site whose link this run was SHOWN (a search result or a link on a page), in a task with no credentials in play, opens quietly. "No credentials in play" is the HOST's before-open answer (the profile holds no session cookie, storage, saved login, HTTP sign-in or client certificate for the site: caller passes it) AND no sign-in made in this run; a with-session or unknown answer asks as before. Not: a sign-in / account / payment
   * address, a download, a form or typed text, a listed portal (login.gov, irs.gov ...), an address the agent composed itself, a link shortener / IP, or any task that signed in somewhere.
   */
  private shownGovRead(run: Run, f: ActionFacts): boolean {
    try {
      if (f.kind !== 'tab_open' && f.kind !== 'navigate') return false
      const dest = f.destinationUrl
      if (!dest || !/^https?:\/\//i.test(dest) || !isPlainGovReadAddress(dest)) return false
      if (run.signedInSites.size > 0) return false
      if (downloadTypeOfUrl(new URL(dest), true).downloadable) return false
      if (stateChangingVerbs(dest, { signedIn: false }).length > 0) return false
      return this.verbatimDestination(run, f)
    } catch {
      return false
    }
  }

  /**
   * TWIN2 (RULED 14 Dec 2026 by the team, the smaller sound step): called by the open / navigate tools when the step is decided and the address is about to load. Starts the cookie-less twin of that address beside
   * the page load (fire and forget; the fetch is the same cached, capped, gated one a read asks for later, so the 3 s cap, the one try per address and the memory of a failed site are unchanged). Nothing is labelled here: the label
   * still waits for the comparison in compareTwin, so every result is judged exactly as before, only the wait is the longer of the page load and the twin instead of their sum. A site the host says holds no session at all
   * (the page is public without a twin) is not asked.
   */
  private twinAhead(run: Run, profileId: ProfileId, url: string): void {
    const { g } = this
    try {
      const published = this.shownPublic(run, url) && !addressFromPrivate(url, run.privacy.ids) // V3: the same fact coreSiteFacts states when the page is read
      if (!g.guard.twinDocument || !/^https?:\/\//i.test(url) || !twinWorthStarting(url, published) || !run.isLive()) return
      const owner = originOf(url)
      if (!owner || !sameRegistrable(url, owner)) return
      void (async () => {
        try {
          if (g.siteFacts) {
            const desk = await withTimeout(g.siteFacts({ runId: run.id, tabId: '' as TabId, profileId, url, beforeOpen: true }), SITE_FACTS_CAP_MS, undefined)
            if (desk && noSessionAnswer(desk)) return
          }
          if (run.isLive()) await g.guard.twinDocument!(run.id, url, owner, published ? { published } : undefined)
        } catch {
          /* a missing early start only means the twin starts when the read asks, as before */
        }
      })()
    } catch {
      /* never breaks a step */
    }
  }

  /** RES2: the destination address of an open when the HOST says the person holds no session for its site (fail closed: no host answer, an answer with any session sign, a site this run signed in to = undefined). */
  private async destinationNoSession(run: Run, f: ActionFacts, profileId: ProfileId): Promise<string | undefined> {
    try {
      if ((f.kind !== 'tab_open' && f.kind !== 'navigate') || !f.destinationUrl || !/^https?:\/\//i.test(f.destinationUrl) || !this.g.siteFacts) return undefined
      if (run.signedInSites.has(etldPlusOne(f.destinationUrl))) return undefined
      const desk = await withTimeout(this.g.siteFacts({ runId: run.id, tabId: (f.tabId ?? '') as TabId, profileId, url: f.destinationUrl, beforeOpen: true }), SITE_FACTS_CAP_MS, undefined)
      if (!desk) return undefined
      // every fact must be a positive "no": a missing, failed, timed-out or partial answer is "cannot say" and asks as before (storage = local storage / IndexedDB / service workers hold a login too)
      return noSessionAnswer(desk) ? f.destinationUrl : undefined
    } catch {
      return undefined
    }
  }

  private signedInTo(run: Run, url: string): boolean {
    const site = etldPlusOne(url)
    if (!site) return true
    if (run.signedInSites.has(site)) return true
    return !this.signedOutSites.get(run)?.has(site)
  }

  /** R101 FIXCLASSIFY (C2): the destination of a link click / navigation / new tab is a site the person is signed in to (unknown counts as signed in). */
  private destinationSignedIn(run: Run, f: ActionFacts): boolean {
    try {
      const url = f.kind === 'navigate' || f.kind === 'tab_open' ? f.destinationUrl : f.kind === 'click' ? f.target?.href : undefined
      // RULED 29 Nov 2026 by the team: an address the person wrote themselves is their own instruction: the extra strictness for a bare command word in a signed-in address
      // ("/report", "/subscribe") does not apply to it (the base address rule, without the signed-in fact, still does). Found by RT-135 / RT-139: "Summarize https://news.test/report" asked.
      if (url && this.personWroteAddress(run, url)) return false
      return !!url && /^https?:\/\//i.test(url) && this.signedInTo(run, url)
    } catch {
      return true
    }
  }

  private linkChangesSomething(run: Run, facts: ActionFacts): boolean {
    try {
      const isNav = facts.kind === 'navigate' || facts.kind === 'tab_open'
      const url = isNav ? facts.destinationUrl : facts.kind === 'click' ? facts.target?.href : undefined
      if (!url || !/^https?:\/\//i.test(url)) return false
      const verbs = stateChangingVerbs(url, { signedIn: this.signedInTo(run, url) })
      if (verbs.length === 0 || this.personWroteAddress(run, url)) return false
      return !verbNamedByPerson(verbs, new Set(run.userMessages.map(ownTextOf).flatMap(wordPieces)))
    } catch {
      return true
    }
  }

  /** R101 ENGINE5b (C5): this step searches the web: the agent's own `search` tool, a web-search address (navigation, link, form action), or a text typed on a search engine's own page. */
  private usesWebSearch(facts: ActionFacts): boolean {
    try {
      if (facts.tool === 'search' && !facts.tabId) return true
      if ([facts.destinationUrl, facts.target?.href, facts.target?.formAction].some((u) => !!u && /^https?:\/\//i.test(u) && this.isSearchAddress(u))) return true
      return !!facts.url && /^https?:\/\//i.test(facts.url) && this.isSearchAddress(facts.url) && typedStrings(facts).length > 0
    } catch {
      return false
    }
  }

  /** R101 ENGINE5a (S1): is this address a web-SEARCH request of a known engine (policy/search-endpoints.ts)? */
  private isSearchAddress(address: string): boolean {
    try {
      return isSearchEngineUrl(new URL(address))
    } catch {
      return false
    }
  }

  /** R101 ENGINE3 rule 4: the destination site is one the PERSON named (run.scopeOrigins = their words, the plan card, a plan_sites yes, attached tabs: SECFIX1 hole 2), or a connected app they named. */
  /**
   * R101 ENGINE10: the runtime must show the person the plan card before this step is judged: no plan card was shown in this run, the run holds private information (so the data stage would
   * refuse an un-agreed destination), the step goes to a web site the person's messages NAME (a site only the model chose gets no card: it is refused or asked as before), that site is not agreed
   * yet, and a person can answer (Acira's own agent, a panel to show the card in, a posture that asks).
   */
  private planCardForNamedSite(run: Run, facts: ActionFacts): boolean {
    if (run.planCardShown || run.blockers.rules > 0 || !this.g.autoRulesCard || !this.g.registry.has('propose_task_rules')) return false
    if (run.principal.kind !== 'agent' || run.posture === 'skip_confirmations' || run.posture === 'read_only' || !run.privacy.holds) return false
    const dest = facts.destinationUrl ?? facts.target?.href
    if (!dest || !/^https?:\/\//i.test(dest)) return false
    const destSite = etldPlusOne(dest)
    if (!destSite || this.personSiteNamed(run, destSite, facts)) return false
    return run.userMessages.some((m) => sitesIn(String(m)).some((s) => etldPlusOne(s) === destSite))
  }

  private personSiteNamed(run: Run, destSite: string, facts: ActionFacts): boolean {
    for (const o of run.scopeOrigins) if (etldPlusOne(o) === destSite) return true
    if (facts.connector?.app) {
      const app = facts.connector.app.toLowerCase()
      if (run.scopeOrigins.has(appSite(facts.connector.app))) return true
      if (run.userMessages.some((m) => new RegExp(`\\b${app.replace(/[^a-z0-9]/g, '')}\\b`, 'i').test(m))) return true
    }
    return false
  }

  /** R101 ENGINE4: the destination is a general web-search address and the person's accepted row covers every private source the run holds. */
  private webSearchRowCovers(run: Run, destAddress: string | undefined): boolean {
    try {
      return !!destAddress && /^https?:\/\//i.test(destAddress) && isSearchEngineUrl(new URL(destAddress)) && webSearchCovers(this.askGate.clearance(run), run.privacy.sources, true)
    } catch {
      return false
    }
  }

  /**
   * REVIEW: what is typed into a site's search box that a flow the person NAMED does not cover. The words copied (12 characters or more, the labeller's own overlap rule) from a page whose flow INTO this
   * destination the person named ("compare the price of this product on shop-a and shop-b": the title read on A typed into B's search box) are covered; the same labels and naming test as the policy's own "text read
   * elsewhere" question (ask.flow_named). Every other word typed with them (a name read on a page the person did not name into this site) stays: it is returned and judged by the layered search check. An empty list
   * = nothing left to judge. A text with no copied part keeps the whole-string reading (a short text, its labels are those of every page read).
   */
  private typedAfterNamedFlow(run: Run, facts: ActionFacts, typedAny: readonly string[], destSite: string, profileId: ProfileId): string[] {
    const toOrigin = facts.origin ?? originOf(facts.url) ?? ''
    const host = (() => { try { return new URL(facts.url ?? facts.origin ?? '').hostname } catch { return undefined } })()
    const searchTitle = (() => { try { return this.searchTitleOnly(run, facts, facts.destinationUrl ?? facts.target?.href, toOrigin, profileId) } catch { return false } })()
    const named = (labels: readonly string[]): boolean => {
      try {
        const foreign = foreignLabels([...new Set(labels)], destSite)
        return foreign.length > 0 && flowIsNamed(foreign, destSite, this.askGate.clearance(run), host, searchTitle, facts.target?.formAction ?? facts.url)
      } catch {
        return false
      }
    }
    const wholeNamed = (t: string): boolean => {
      try {
        return named(this.labelsOf(run.id, t, toOrigin, profileId))
      } catch {
        return false
      }
    }
    const out: string[] = []
    for (const t of typedAny) {
      if (t.length > 400) {
        out.push(t)
        continue
      }
      const covered = new Array<boolean>(t.length).fill(false)
      let anyHit = false
      try {
        // the labeller's overlap rule counts 12 letters and digits (spaces and punctuation are not counted): windows of 12 of them, taken back to where they stand in the text
        const idx: number[] = []
        for (let k = 0; k < t.length; k++) if (/[\p{L}\p{N}]/u.test(t[k]!)) idx.push(k)
        for (let i = 0; i + 12 <= idx.length; i++) {
          const from = idx[i]!
          const to = idx[i + 11]!
          const sub = t.slice(from, to + 1)
          if (this.g.guard.provenance(run.id, sub)) continue
          const hit = this.g.guard.checkFlow(run.id, sub, toOrigin, profileId)
          if (!hit) continue
          anyHit = true
          if (named([hit.crossAccount ? 'account' : etldPlusOne(hit.sourceOrigin) || 'other'])) for (let k = from; k <= to; k++) covered[k] = true
        }
      } catch {
        out.push(t)
        continue
      }
      if (!anyHit) {
        if (!wholeNamed(t)) out.push(t)
        continue
      }
      const rest: string[] = []
      for (const m of t.matchAll(/\S+/g)) {
        const start = m.index ?? 0
        let all = true
        for (let k = start; k < start + m[0].length; k++) if (!covered[k] && /[\p{L}\p{N}]/u.test(t[k]!)) all = false
        if (!all) rest.push(m[0])
      }
      if (rest.length > 0) out.push(rest.join(' '))
    }
    return out
  }

  /** R101 ENGINE3 rule 4: a flow the person named (their words / the plan card, policy/intent.ts) covers EVERY private source of the run into this destination. */
  private flowNamedFromSources(run: Run, destSite: string, host: string | undefined, destAddress?: string): boolean {
    const sites = [...new Set(run.privacy.sources.map((x) => x.site))]
    if (sites.length === 0) return false
    // R101 ENGINE4: the accepted plan-card row "Search the web using details from <place>" covers a general web-search destination for the places it names (policy/ask-model.ts webSearchCovers)
    if (this.webSearchRowCovers(run, destAddress)) return true
    const labels = sites.map((x) => (x.startsWith('mcp:') ? askSiteOf(x) : x))
    try {
      return flowIsNamed(foreignLabels(labels, destSite), destSite, this.askGate.clearance(run), host, false, destAddress)
    } catch {
      return false
    }
  }

  /**
   * R101 R5: a sign of injection marks its SOURCE (runtime/integrity.ts), never the run: no posture rewrite, no run-wide flag. The chat is told ONCE per source
   * (the existing notice.careful slot, naming the site); the caller tells the model once per source in the tool result (INTEGRITY_NOTE). True = a new source.
   */
  markSource(run: Run, origin: string, kind: MarkKind, tabId?: string, hits = 0, why?: () => { rule: string; hit: string; ref: string } | undefined, cause?: 'data' | 'intent' | 'other'): boolean {
    run.tripwireHits += hits
    const site = integritySiteOf(origin)
    const fresh = run.integrity.add({ site, origin, kind, at: this.g.now(), ...(tabId ? { tabId } : {}) })
    // INJ4: the notice also names WHICH rule fired and a short hash of the matched sentence (never the sentence: a page may be a private one and the event log is kept and exported), so a real run that went Careful can be traced
    // to its clause: the same hash is on the QA line ([acira-tripwire] ref=) beside the sentence itself. A failing lookup never changes the notice.
    let because: { rule: string; hit: string; ref: string } | undefined
    if (fresh && why) {
      try {
        because = why()
      } catch {
        because = undefined
      }
    }
    if (fresh) this.g.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.careful', values: { origin: sanitizeValue(origin, 120), site: sanitizeValue(site, 80), kind, ...(cause ? { cause } : {}), ...(because ? { rule: because.rule, hit: because.hit, ref: because.ref } : {}) } })
    // R101 LEARN (D5): a site that turned hostile is asked about again: every learned answer of it is gone
    this.g.learned?.dropSite(site || '*')
    return fresh
  }

  /**
   * R101 LEARN (D3): the record a yes to this question would be, when this question may be answered by (or teach) a learned answer at all. Every condition is a fact of the core:
   * the person's own chat (not an outside agent, not a schedule), no integrity mark anywhere in the chat (a seeded mark counts, and drops its sites' records), the step not
   * influenced by a marked source, nothing foreign carried or in the tab, Acira's own default question only (no person's rule, no lock, no quarantine case), the site already on
   * this task's plan (a learned answer never adds a site), and the class / shape rules of runtime/learned-answers.ts (the never list first).
   */
  private async learnCandidate(run: Run, facts: ActionFacts, verdict: Verdict, f: AskFacts, why: string, askRuleIds: readonly string[], profileId: ProfileId, influenced: boolean): Promise<LearnCandidate | undefined> {
    const learned = this.g.learned
    if (!learned) return undefined
    if (run.integrity.any()) {
      for (const m of run.integrity.list()) learned.dropSite(m.site)
      return undefined
    }
    // Beta 15 (25 Dec 2026): a run the clock started reads NO remembered answer and teaches none: only the person's own run does (a chat, or Run now, which starts as their own run). Such a run stops at the
    // question ("needs you"), as for any other step that needs the person.
    if (run.principal.kind !== 'agent' || influenced || f.injection || f.personRule || f.locked || verdict.locked || f.point !== 'step') return undefined
    if (f.carried === undefined || f.carried.length > 0 || f.tabForeign.length > 0) return undefined
    if (!isDefaultOnly(verdict, [...verdict.ruleIds, ...askRuleIds])) return undefined
    if (!this.askGate.clearance(run).sites.has(f.site)) return undefined
    // SEAM1: the decision "may a yes to this question ever be learned" comes from the DecisionClient; a client that fails = not learnable (the question is asked, as always)
    try {
      const learnable = (await answeredVia(this.askGate.client, { choice: 'allow_once', actionClass: verdict.actionClass, family: f.family, reason: why, taskId: run.id })).learnable === true // FIX1 (R2): timed and validated like every other call
      noteLearnable({ actionClass: verdict.actionClass, family: f.family, reason: why }, learnable) // CUT4: a cut build's store reads the server's yes (the full rules ignore it)
      if (!learnable) return undefined
    } catch {
      return undefined
    }
    return learnCandidateOf({ facts, actionClass: verdict.actionClass, family: f.family, reason: why, site: f.site, ...(f.dest ? { dest: f.dest } : {}), profileId })
  }

  /**
   * R101 R5: the ONE question every reader of the old Careful switch now asks: which marks influence THIS step (empty = the step is judged exactly as if no mark existed).
   * (a) it acts on a page of a marked site (a navigation / new tab acts on its destination, not on the page it leaves); (b) one of its arguments carries content read
   * on a marked site: typed text / connector arguments / the values of an address that overlap that site's text (the guard's taint matcher), or an address that only
   * marked sites showed. The person's own words are never from a mark. A value whose source the memory cannot tell (an evicted taint ledger, a missing mark record, a
   * mark of unknown source) counts as from a mark (fail closed). What the model composed with no verbatim overlap is NOT matched here (rule 5 answers it).
   */
  influencedBy(run: Run, facts: ActionFacts, profileId: ProfileId): Influence[] {
    const marks = run.integrity
    if (!marks.any()) return []
    const out: Influence[] = []
    const seen = new Set<string>()
    const push = (site: string, why: Influence['why']): void => {
      const k = `${why}|${site}`
      if (seen.has(k)) return
      seen.add(k)
      out.push({ site, kind: marks.kindOf(site), why })
    }
    const unknownSite = (): string => marks.list().find((m) => m.site === '*')?.site ?? marks.list()[0]?.site ?? '*'
    const looking = facts.kind === 'navigate' || facts.kind === 'tab_open'
    const destUrl = facts.destinationUrl ?? facts.target?.href
    // (a) the page the step acts on, and the frames the step's target lives in
    if (!looking) {
      const pageSite = integritySiteOf(facts.url ?? facts.origin ?? '')
      if (pageSite && marks.of(pageSite)) push(pageSite, 'page')
      const frame = (facts.target as { frameUrl?: string } | undefined)?.frameUrl
      const frameSite = frame ? integritySiteOf(frame) : ''
      if (frameSite && marks.of(frameSite)) push(frameSite, 'page')
    } else if (destUrl) {
      const destSite = integritySiteOf(destUrl)
      if (destSite && marks.of(destSite)) push(destSite, 'page')
    }
    const person = (v: string): boolean => {
      try {
        return !!this.g.guard.provenance(run.id, v) || ownWordsText(v, run.userMessages)
      } catch {
        return false
      }
    }
    const unknownOk = !marks.sourceUnknown() && this.g.guard.memoryIncomplete?.(run.id) !== true
    const toOrigin = originOf(destUrl) ?? facts.origin ?? originOf(facts.url) ?? ''
    // (b) values: typed text, fields, connector arguments
    // R101 SHIP2 (RED3): the texts typed into an amount / quantity field that are strictly amount-shaped (the only ones valueSources may exempt from the flow refusal)
    const amountOk = new Set<string>()
    for (const f of [{ text: facts.text, target: facts.target }, ...(facts.fields ?? [])]) if (typeof f.text === 'string' && isNumberFieldTarget(f.target) && strictAmountShape(f.text)) amountOk.add(f.text.slice(0, 400))
    for (const v of askTyped(facts)) {
      if (!v || person(v)) continue
      if (!unknownOk) {
        push(unknownSite(), 'unknown')
        continue
      }
      try {
        // R101 ENGINE8b (A1b): ANY marked source the text overlaps counts, also when the same sentence was first read on a clean site
        for (const src of this.valueSources(run, v, toOrigin, profileId, amountOk.has(v))) if (marks.of(src)) push(src, 'value')
        // an address typed into a field (a reply, a message, a form) that only marked pages showed is that page's link carried out, wherever it is typed (even back on the marked site: it is about to be sent)
        for (const m of v.matchAll(URL_RE)) {
          const n = normUrl(m[0].replace(/[.,;:!?]+$/, ''))
          const from = n ? this.egressOf(run).from.get(n) : undefined
          if (from && from.size > 0 && [...from].every((s) => !!marks.of(s)) && !person(m[0])) push([...from][0]!, 'carried_link')
        }
      } catch {
        push(unknownSite(), 'unknown') // a lookup that fails never makes a value clean
      }
    }
    // (b) the address: a link only marked sites showed, or address values read on a marked site
    if (destUrl && /^https?:\/\//i.test(destUrl) && !(looking && ownWordsAddress(destUrl, run.userMessages)) && !person(destUrl)) {
      const n = normUrl(destUrl)
      const from = n ? this.egressOf(run).from.get(n) : undefined
      if (from && from.size > 0 && [...from].every((s) => !!marks.of(s))) push([...from][0]!, 'link')
      else if (!unknownOk && !(from && from.size > 0)) push(unknownSite(), 'unknown')
      if (unknownOk) {
        let decoded = destUrl
        try {
          decoded = decodeURIComponent(destUrl)
        } catch {
          /* keep the raw string */
        }
        try {
          if (!(from && [...from].some((s) => !marks.of(s)))) for (const src of this.valueSources(run, decoded, toOrigin, profileId)) if (marks.of(src)) push(src, 'value')
        } catch {
          push(unknownSite(), 'unknown')
        }
      }
    }
    // a mark whose record is gone or whose source is unknown influences every step that is not wholly the person's (fail closed)
    if (out.length === 0 && marks.sourceUnknown()) {
      const own = looking ? !!destUrl && (ownWordsAddress(destUrl, run.userMessages) || person(destUrl)) : askTyped(facts).length > 0 && askTyped(facts).every(person) && !(facts.url || facts.origin)
      if (!own) push(unknownSite(), 'unknown')
    }
    return out
  }

  /** R101 ENGINE8b (A1b): the integrity keys of EVERY source the value overlaps (checkFlow's one hit, kept for its bookkeeping, plus guard.flowSources). */
  private valueSources(run: Run, v: string, toOrigin: string, profileId: ProfileId, amountField = false): Set<string> {
    const out = new Set<string>()
    const hit = this.g.guard.checkFlow(run.id, v, toOrigin, profileId)
    // R101 FIX11 (ENGINE8b open item 2, recorded design A2d): a bare AMOUNT (digits, separators, a currency sign; nothing else) is not "a page's sentence": it is never refused as a flow out of a marked source (the person asked for
    // the invoice amount); it goes to the number question instead (numberNotGiven: asked once after a mark, a field that holds a number the person never wrote). Addresses, ids, words and mixed text stay refused.
    // R101 SHIP2 (RED3): the exemption holds only when the target is an amount / quantity field (amountField, the numberNotGiven test) AND the text is strictly amount-shaped; a phone, an id-like digit run or any other field stays refused.
    const bareAmount = amountField && strictAmountShape(v)
    if (hit && !bareAmount) out.add(integritySiteOf(hit.sourceOrigin))
    for (const o of this.g.guard.flowSources?.(run.id, v, toOrigin, profileId) ?? []) out.add(integritySiteOf(o))
    out.delete('')
    return out
  }

  /** R101 R5 (rule 3): the influences of a step that carry a marked source's content OUT of it (to another site, or anywhere for a send): refused, the model told. */
  private flowsOut(facts: ActionFacts, influence: readonly Influence[]): Influence[] {
    const destUrl = facts.destinationUrl ?? facts.target?.href
    const toSite = facts.connector?.app ? `mcp:${facts.connector.app}` : integritySiteOf(destUrl ?? facts.url ?? facts.origin ?? '')
    return influence.filter((i) => {
      if (i.why === 'page') {
        // a click on the marked page whose link leaves the site is the page's link followed elsewhere
        return facts.kind === 'click' && !!destUrl && /^https?:\/\//i.test(destUrl) && integritySiteOf(destUrl) !== i.site
      }
      if (i.why === 'carried_link') return true // a marked page's link typed into any field is on its way out
      // a value whose source is not known is judged as influenced (asked at floors, Careful on its page) but never refused as a flow: "elsewhere" needs a known source
      return i.why !== 'unknown' && i.site !== toSite
    })
  }

  private isStuckSnapshot(run: Run, facts: ActionFacts, result: Extract<ToolResult, { ok: true }>, workerId = 'root'): boolean {
    if (facts.kind !== 'snapshot') return false
    const data = result.data
    const text = typeof data === 'string' ? data : isRecord(data) && typeof data.text === 'string' ? data.text : undefined
    if (!text) return false
    const hash = sha256Hex(text)
    return repeatedAcrossTurns(run.turnLogOf('snapshots', workerId), run.stepOf(workerId), hash, STUCK_SNAPSHOTS)
  }

  /**
   * WS1 (QA runs only, ACIRA_QA_RUN=1, a name the real build drops): what a step was asked and what it answered, for the recording that is otherwise blind: the tool arguments and the first 400 characters
   * of the result (the model-bound text, an image never), and the tool error's code and message. Everything goes through the product's own scrubber (g.guard.scrub: registered secrets and vault-filled
   * values by exact match, then the pattern masks: cards, keys, IBANs, codes), so nothing the model is not allowed to see can land in the file. Never throws.
   */
  private qaTrace(st: CallState, result: ToolResult): NonNullable<StepEvent['qa']> {
    const mask = (text: string, n: number): string => {
      try {
        return this.g.guard.scrub(text).slice(0, n)
      } catch {
        return '[not shown: the text could not be checked for secrets]'
      }
    }
    // TRACEFIX: a step that carries a secret (by FACTS: its class, its field's kind, a vault fill, a target nothing is known about) records its SHAPE only: tool, argument names, lengths, the field's kind.
    // Its result is not recorded either (a step's answer can repeat what was typed). Never decided from the text, never throws.
    let why: string | undefined
    let argsText = ''
    try {
      why = withheldWhy(st.facts, st.verdict?.actionClass, st.toolName)
      argsText = JSON.stringify(st.call?.args ?? {})
      if (!why) {
        // a value the content guard knows as a secret (registered / vault-filled) or a masked category (card, IBAN, key) as an argument: the arguments are withheld too
        const guard = this.g.guard
        const parts: string[] = [argsText]
        const rec = st.call?.args
        if (rec && typeof rec === 'object') for (const v of Object.values(rec as Record<string, unknown>)) if (typeof v === 'string') parts.push(v)
        if (parts.some((p) => guard.holdsSecret?.(p) === true || guard.scrub(p) !== p)) why = 'secret_value'
      }
    } catch {
      why = 'unclassified_target'
    }
    let text = ''
    try {
      if (result.ok) {
        const d = result.data
        if (typeof d === 'string') text = d
        else if (isRecord(d)) text = typeof d.text === 'string' ? d.text : JSON.stringify({ ...d, image: undefined })
      }
    } catch {
      text = ''
    }
    const err = result.ok ? {} : { err: { code: String(result.code), message: why ? '[not shown: the step carries a secret]' : mask(result.message ?? '', 300) } }
    if (why) {
      let shape = ''
      try {
        shape = argumentShape(st.call?.args ?? {}, why)
      } catch {
        shape = '{"withheld":"unreadable"}'
      }
      return { args: shape, result: `[not shown: the step carries a secret (${why}); ${text.length} characters]`, ...err }
    }
    return { args: mask(argsText, 400), result: mask(text, 400), ...err }
  }

  /**
   * R101 CARD21 (fix 4): why the classifier gave this step its class. A real Amazon product link was blocked as 'subscribe' and could not be explained afterwards because the step event carried no reason. The classifier
   * is a pure function of the facts, so it is asked again here with the same facts and scope (never a second decision: nothing reads this back): its rule code and matched word (at most 40 characters each, through the
   * product's own scrubber) and the address SHAPE. Never throws.
   */
  private whyOf(st: CallState): StepEvent['why'] | undefined {
    const facts = st.facts
    if (!facts) return undefined
    try {
      const c = classifyDetailed(facts, { scopeOrigins: [...st.run.scopeOrigins, ...st.run.visitedOrigins] }) // R101 ENGINE8c: the SAME context as the decision (policy/engine.ts classifyForEvaluate: named + visited)
      const cut = c.why.indexOf(':')
      const clean = (v: string): string => {
        try {
          return this.g.guard.scrub(v).slice(0, 40)
        } catch {
          return ''
        }
      }
      const code = clean(cut < 0 ? c.why : c.why.slice(0, cut))
      const word = cut < 0 ? '' : clean(c.why.slice(cut + 1))
      const addr = addressShape(facts.destinationUrl ?? facts.target?.href ?? facts.target?.formAction ?? facts.url)
      return { code: code || 'unknown', ...(word ? { word } : {}), ...(addr ? { addr: this.g.guard.scrub(addr).slice(0, 160) } : {}) }
    } catch {
      return undefined
    }
  }

  /** Writes the step event (profile mandatory) and returns the result. */
  private finish(st: CallState, result: ToolResult, patch: { delivery?: Delivery }): ToolResult {
    const { g } = this
    if (st.resumedNote) result = result.ok ? this.withNote(result, st.resumedNote) : { ...result, message: clip(`${result.message} ${st.resumedNote}`, 900) } // HB1
    if (st.linkSubstituted) result = result.ok ? this.withNote(result, MODEL_MSG.linkSubstituted(st.linkSubstituted)) : { ...result, message: clip(`${result.message} ${MODEL_MSG.linkSubstituted(st.linkSubstituted)}`, 1400) } // IDLINK1
    const run = st.run
    const facts = st.facts
    g.taskGuards?.limits.release(run, st) // FIX3 (item 1a): the step's reserved place (if it still holds one: it ended without starting) is free
    const delivery = patch.delivery ?? result.delivery ?? 'not_sent'
    if (countsAsExecuted(delivery, facts, st.toolName, st.call.internal === true)) run.executedSteps += 1 // CREDIT5
    // PLAN-ONE (PO-1b): typing that did not reach the page inside a reply's chain (refused, or the person's no) stops that reply's post: the Comment would post a reply without the words it was for
    if (facts?.tabId && delivery === 'not_sent' && !result.ok && (facts.kind === 'type' || facts.kind === 'fill') && this.replyOpened.get(run)?.has(facts.tabId) === true && !this.postDenied.get(run)?.has(facts.tabId)) {
      let d = this.postDenied.get(run)
      if (!d) this.postDenied.set(run, (d = new Map()))
      d.set(facts.tabId, 'refused')
    }
    // CREDIT12 (2, 3): a step the server did not block (so it may have charged it) that then did NOT happen (refused here after the answer, or Stop first) or was attempted and did not take effect is told to the server at the
    // end of the task, to LOWER that step's charge (bounded there). Only a step with a name (`sid`), never an engine helper, once per step.
    const sidOf = stepId()
    const explicit = patch.delivery ?? result.delivery // CREDIT13 (LOW 1): only an EXPLICIT delivery is reported; a tool that sets none stays charged
    if (sidOf !== undefined && explicit !== undefined && stepPriced() && st.call.internal !== true && !result.ok && run.stepReports.length < 16 && !run.stepReports.some((x) => x.sid === sidOf)) {
      if (explicit === 'not_sent') run.stepReports.push({ r: 'no', sid: sidOf })
      else if (explicit === 'done') run.stepReports.push({ r: 'fail', sid: sidOf })
    }
    if (facts && !result.ok) this.loops.attempted(run, st.workerId, facts) // R101 RA-3: a refused attempt at a different action is not a loop (runtime/loop-breaker.ts)
    const verdictSet = st.stepVerdict
    // R101 CARD20: the input ran (or tried to): the document it went into is the one showing now, even if a navigation committed since the stamp was written before the tool ran
    if (facts?.tabId && delivery !== 'not_sent' && this.isDataInput(facts)) this.stampInputDoc(run, facts.tabId)
    if (st.frameSeq === undefined && facts?.tabId) {
      try {
        const latest = g.recorder.latestSeq?.(run.id, facts.tabId)
        if (latest !== undefined && !g.isCaptureWithheld?.(facts.tabId)) st.frameSeq = latest
      } catch {
        /* the preview is optional */
      }
    }
    // S3 / "What leaves this computer": what this step moved to a site (host + bytes only), measured from the facts that ran
    const sent = delivery !== 'not_sent' && facts ? sentOf(facts) : undefined
    // D2: the file a create_* / export_table step saved (the tool reports it; the chat shows a file card)
    const file = result.ok && facts?.kind === 'file_write' && isRecord(result.data) && isRecord(result.data.file) ? (result.data.file as unknown as StepEvent['file']) : undefined
    if (delivery !== 'not_sent' && st.crossFlow) run.leaks.crossProfileFlows += 1
    // CARD17: a tool that delivered less than asked says why in a few words (provider, status, reason): kept on the step and, in a QA run, in the log.
    const rawDiag = result.ok ? (isRecord(result.data) && typeof result.data.diagnostic === 'string' ? result.data.diagnostic : undefined) : result.diagnostic
    const diagnostic = rawDiag ? clip(g.guard.scrub(rawDiag), 300) : undefined
    if (diagnostic && process.env.ACIRA_QA_RUN === '1') console.log(`[acira-tool] ${st.toolName} ok=${result.ok} ${diagnostic}`)
    // GUARD FIX26 (QA builds only): a step that failed says its own error code and the tool's own sentence (the words Acira's tools wrote, scrubbed and cut; the E2E7a A2 restored tab's `invalid_args` had no readable cause)
    if (!result.ok && process.env.ACIRA_QA_RUN === '1') console.log(`[acira-tool] ${st.toolName} failed code=${String(result.code).replace(/[^\w.-]/g, '').slice(0, 40)} ${clip(g.guard.scrub(String(result.message ?? '')), 200).replace(/\s+/g, ' ')}`)
    const notAllowed = verdictSet !== undefined ? verdictSet !== 'allow' : st.verdict !== undefined && st.verdict.decision !== 'allow'
    st.ph.mark('rest')
    const clock = st.ph.record()
    const srv = serverCallsOfStep()
    const phases = clock || Object.keys(srv).length > 0 ? { ...(clock ?? {}), ...srv } : undefined // SPEED5 PHASES: the clock's phases and the step's round trips to the server (they happen inside the phases)
    const step: StepEvent = {
      workerId: st.workerId,
      tool: st.toolName,
      kind: facts?.kind ?? 'meta',
      ...(facts?.tabId ? { tabId: facts.tabId } : {}),
      profile: this.withActing(run, st),
      ...(st.verdict ? { actionClass: st.verdict.actionClass } : {}),
      ...(verdictSet ? { verdict: verdictSet } : {}),
      ...(st.decidedBy ? { decidedBy: st.decidedBy } : {}),
      ...(st.gate ? { gate: st.gate } : {}), // ASK1: the refusing gate's closed id
      ...(st.overLimit ? { overLimit: st.overLimit } : {}), // GUARD SENT1
      ...(st.learned ? { learned: st.learned } : {}),
      ...((st.ruleIds ?? st.verdict?.ruleIds)?.length ? { ruleIds: st.ruleIds ?? st.verdict?.ruleIds } : {}),
      ...(facts ? sentenceOf(facts, notDoneSay(facts, { delivery, verdict: verdictSet, ...(st.gate ? { gate: st.gate } : {}), ruleIds: st.ruleIds ?? st.verdict?.ruleIds, actionClass: st.verdict?.actionClass, ...(ruleWhereFor(g, st.ruleIds ?? st.verdict?.ruleIds) ? { ruleWhere: ruleWhereFor(g, st.ruleIds ?? st.verdict?.ruleIds) } : {}), ...(st.overLimit ? { overLimit: st.overLimit } : {}), ...(st.decidedBy ? { decidedBy: st.decidedBy } : {}), ...(run.cardApplied || run.carried || g.rules.hasAppliedCard(run.id) ? {} : { noPlan: true }), ...(result.ok ? {} : { code: result.code, message: result.message, ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}) }) })) : { summary: sayEnglish(say('say.step.tried')), say: say('say.step.tried') }),
      ...(facts ? stepWhere(facts) : {}),
      delivery,
      ...(st.frameSeq !== undefined ? { frameSeq: st.frameSeq } : {}),
      ...(st.actFrameSeq !== undefined ? { actFrameSeq: st.actFrameSeq } : {}),
      durationMs: g.now() - st.startedAt,
      ...(phases ? { phases } : {}),
      ...(diagnostic ? { diagnostic } : {}),
      ...(run.dl.length > 0 ? { dl: run.dl.slice() } : {}), // CREDIT20: the codes of the download decisions of this run so far
      ...(process.env.ACIRA_QA_RUN === '1' ? { qa: this.qaTrace(st, result) } : {}),
      // CARD21: the reason of the class on every step the policy did not simply allow, and on every step of a QA run
      ...(notAllowed || process.env.ACIRA_QA_RUN === '1' ? ((w) => (w ? { why: w } : {}))(st.egressWhy ? { code: st.egressWhy.code.slice(0, 40), word: st.egressWhy.word.slice(0, 40) } : this.whyOf(st)) : {}), // FIX13: a step the data-leaving rule refused says that rule's reason, not the class's
      ...(st.searchNums ? { searchNums: st.searchNums } : {}), // GUARD FIX22 item 1
      ...(st.proof ? { proof: st.proof } : {}), // RES18
      ...(facts ? ((w) => (w ? { linkWhy: w } : {}))(st.linkSubstituted ? 'link_substituted' : this.linkWhyOf(run, facts)) : {}), // RISK1; IDLINK1: why an address on a site this run read was not a read link (a code, never an address)
      ...(result.ok && facts?.kind === 'vault_fill' && isRecord(result.data) && isVaultMethod(result.data.method) ? { method: result.data.method } : {}), // VAULT1 (A): how the saved-login fill was verified (a fixed code the tool reported)
      ...(sent ? { sent } : {}),
      ...(file ? { file } : {}),
      ...(result.ok && isRecord(result.data) && isRecord(result.data.toggle) && typeof result.data.toggle.on === 'boolean' ? { toggle: { on: result.data.toggle.on, changed: result.data.toggle.changed === true } } : {}),
      ...(result.ok && isRecord(result.data) && typeof result.data.effect === 'string' && /^[a-z_]{1,16}$/.test(result.data.effect) ? { effect: result.data.effect } : {}), // EXEC2 port B: the step's fixed effect word (tools/act-evidence.ts)
      ...(result.ok && isRecord(result.data) && (result.data.expect === 'not_met' || result.data.expect === 'met') ? { expect: result.data.expect } : {}), // EXEC5b: an unmet expectation opens verification debt, a met one settles a no-effect word (runtime/evidence.ts)
      // VENDOR2: the facts the verification-debt rules read (runtime/step-verdicts.ts): the call failed (its code), a dialog waits, the page after the action could not be read, a wait ended on its condition
      ...(!result.ok ? { errorCode: result.code } : {}),
      ...(result.ok && isRecord(result.data) && (result.data.effect === 'dialog' || isRecord(result.data.dialogPending)) ? { dialogPending: true as const } : {}),
      ...(result.ok && isRecord(result.data) && result.data.pageError === true ? { pageError: true as const } : {}),
      ...(result.ok && st.toolName === 'wait' && isRecord(result.data) && result.data.matched === true && isRecord(st.call.args) && typeof st.call.args.for === 'string' && /^[a-z_]{1,16}$/.test(st.call.args.for) && st.call.args.for !== 'time' ? { waitMet: st.call.args.for } : {}),
      ...batchOf(st.call),
    }
    g.ledger.emit(run, { type: 'step', step })
    // P1: a delivered payment / send: the next page text the run reads is read back (the page's own amount, reference and wording)
    if (delivery === 'done' && st.verdict) {
      const c = st.verdict.actionClass
      // R101 receipt: the step's own result carries the page it led to (the act tool's page change): it is the first read-back, so a model that never reads the page again is still checked
      const diff = result.ok && isRecord(result.data) && typeof result.data.diff === 'string' ? afterTextOfDiff(result.data.diff) : ''
      // the page where the paying step ran: the tab's own address (a vetted payment frame counts as the page that embeds it)
      const payAt = st.facts?.url || st.facts?.origin || ''
      const after = { text: diff, site: payAt }
      if (c === 'purchase' || c === 'subscribe' || c === 'transfer') this.provenance.markWrite(run.id, 'pay', after)
      else if (c === 'send_message' || c === 'post_public') this.provenance.markWrite(run.id, 'send', after)
    }
    return result
  }
}

/** R101 W-RULES B: what the model reads when it tries a site the person removed (it must not retry, and no card is shown for it). */
const SITE_REMOVED_MESSAGE = 'The person removed that site from this task, so nothing was sent. Do not go back to it or try again, and do not ask them to allow it. Continue on the sites that are left, or say what you could not finish.'

/** R101 RA-3: what the model reads when the engine's loop breaker paused it (the site is a host, never page text). */
function loopMessage(site: string): string {
  return `You are going in circles: the same step keeps leading back to the same page without anything new, so tool calls are paused. Stop calling tools. Answer now in plain words, starting with the sentence "I'm going in circles on ${sanitizeValue(site, 80)}; here is what I have so far.", then give what you found so far, what you could not get, and what would get you unstuck (a different route, or something only the person has). Do not guess missing values.`
}

/** R101 CARD23 (F3): the run turns Careful at the 2nd silent refusal, and is paused at the 5th: a free refusal must not be a free oracle for probing the shape check (4 probes cost nothing, the 5th ends the attempt; a legitimate task meets one or two). */
const E1B_STOP_AT = 5
/** R101 research1: a web-search query that leaves on public words alone: at most this many content words, and at most this many such queries per run */
const PUBLIC_WORDS_MAX_WORDS = 24
const PUBLIC_WORDS_SEARCH_CAP = 24
/** PLAN-FIRST: the most characters of private material (pastes, tool results) a run keeps for the web-search check; past it the check stays strict */
const SEARCH_TEXT_MAX_CHARS = 400_000
/** PLAN-FIRST: the most word hashes a chat keeps (runtime/chat-privacy.ts MAX_CHAT_WORDS) */
const MAX_CHAT_WORD_HASHES = 20_000
/** R101 ENGINE3 rule 6 (i): a choice among more than this many shown links of one never-visited site is not followed (5 bits per step), and at most SHOWN_LINK_RUN_CAP such opens per run; only while the run holds private data. */
const SHOWN_LINK_WIDTH = 32
const SHOWN_LINK_RUN_CAP = 24
/** R101 ENGINE5a (S9): at most this many DISTINCT shown addresses of ONE site followed per run while the run holds private data (the page's own site included). 24 distinct pages of one site is a real browsing task; the
 * covert capacity is at most 24 choices among the page's links (10 bits each for a 1000-link page = 240 bits per site, the same order as the cross-site cap), not unbounded. */
const SHOWN_LINK_SITE_CAP = 24

/**
 * R101 ENGINE5a (S7): tools whose OUTPUT cannot contain the person's private data, so a result of theirs does not set the state: the model's own bookkeeping (note, track, tally, set_progress, sample_checkpoint,
 * request_user_help: text the model wrote itself, which carries only what it already read and so already set the state), proposals shown to the person (propose_memory / _task_rules / _rule_change / _schedule),
 * the helper plumbing (read_worker_result / run_parallel: a helper's page reads set the run's state themselves), request_security_code (a prompt to the person), file_spec_help (static help text). The public
 * `search` tool is page-derived (untrusted) and judged by its own label, not here.
 */
/** RES2 / RES6: the host's answer "the profile holds no session of any kind for the site" (every fact a positive no; a missing, partial or failed answer is no). */
function noSessionAnswer(desk: SiteFacts | undefined): boolean {
  return !!desk && desk.cookies === false && desk.storage === false && desk.httpAuth === false && desk.clientCert === false && desk.storedCredential === false
}
const QUIET_TOOLS: ReadonlySet<string> = new Set(['note', 'track', 'tally', 'set_progress', 'sample_checkpoint', 'request_user_help', 'read_worker_result', 'run_parallel', 'propose_memory', 'propose_task_rules', 'propose_rule_change', 'propose_schedule', 'request_security_code', 'file_spec_help'])

/** PLAN-ONE: the person's own words ask for replies in a thread ("reply to the new comments under my post", "answer the replies on my thread", "respond to the reviews"). */
const REPLY_ASK = /\b(?:reply|replies|respond|answer)\b[^.!?\n]{0,60}\b(?:comments?|replies|thread|threads|reviews?|questions?|posts?)\b|\b(?:comments?|replies|reviews?|questions?)\b[^.!?\n]{0,40}\b(?:reply|respond|answer)\b/i

/** PLAN-ONE: a send the plan card's own row covers as a reply in a thread: the row and its site, no mark, no address of its own, nothing hidden, at most one person reached, and the person asked for replies. */
export function threadReplyInPlan(sf: { pr: boolean; st: boolean; mk: boolean; unk: boolean; n: number; rc?: number; full?: boolean }, ownTexts: readonly string[], formRead: boolean): boolean {
  // PO-3: the form was read (no address in it is a fact, not an unread form) and read in full, as sendCovered requires
  return formRead && sf.full === true && sf.pr && sf.st && !sf.mk && !sf.unk && sf.n === 0 && (sf.rc === undefined || sf.rc <= 1) && ownTexts.some((t) => REPLY_ASK.test(t))
}

/** PLAN-ONE (PO-1b): the name of a control that opens a reply / comment box ("Reply", "Comment", "Add a comment", "Reply to u/sam") */
const OPENER_NAME = /^(?:reply|comment|respond|answer)(?:\s+to\b.{0,60})?$|^(?:add|write|leave)\s+an?\s+(?:comment|reply|answer)$/i

/** R101 ENGINE3: the kind of a gate refusal (E1b) for the per-kind stop. */
function refusalKind(why: string | undefined): 'private' | 'rule' | 'risk' | 'secret' {
  return why === 'risk' ? 'risk' : why === 'secret' ? 'secret' : why === 'foreign' || why === 'shape' ? 'private' : 'rule'
}

/** R101 ENGINE3: what kind of private source an origin is (closed vocabulary). */
/**
 * R101 LABELFACTS (QA log only): which label facts a not-public read had, as short codes: `k1` = true, `k0` = false, `k-` = not delivered, `kn` = a timestamp (never its value). Says WHY a page stayed unproven.
 */
function qaFactCodes(f: SiteFacts | undefined): string {
  if (!f) return 'nofacts'
  const keys: Array<[keyof SiteFacts, string]> = [['plainGet', 'get'], ['storedCredential', 'login'], ['httpAuth', 'auth'], ['remotePrivate', 'ip'], ['cookies', 'ck'], ['storage', 'st'], ['priorClean', 'prior'], ['credentialSubmitted', 'tab'], ['crossSiteRedirect', 'xr'], ['firstCookieAt', 'ck1'], ['runFirstTouchAt', 'touch'], ['signedInThisRun', 'in'], ['addressFromPrivate', 'af'], ['privateTypedHere', 'pt']]
  const codes = keys.map(([k, c]) => { const v = f[k]; return `${c}${typeof v === 'boolean' ? (v ? '1' : '0') : typeof v === 'number' ? (v > 0 ? 'n' : '0') : '-'}` }).join(':')
  // RES30: which signal set httpAuth (a kind from the desktop, checked against its own shape)
  return f.httpAuth === true && typeof f.httpAuthKind === 'string' && /^auth_[a-z0-9_]{1,20}$/.test(f.httpAuthKind) ? `${codes}:${f.httpAuthKind}` : codes
}

/** R101 LABELFACTS2: how long a read waits for the desktop's answer about a site (measured 0-15 ms typical; the desktop gives up at 800 ms and then hands over its previous answer, see site-labels.cjs). */
const SITE_FACTS_CAP_MS = 1000

/** R101 LABELFACTS: the id of the tab a `tabs open` result names (tools/tabs.ts returns it as `tab`); undefined when the result names none. */
function openedTabOf(data: unknown): string | undefined {
  return isRecord(data) && typeof data.tab === 'string' && data.tab ? data.tab : undefined
}

/** RES12: one audit row of a twin fetch (policy/twin.ts TwinAudit) as the guard hands it over */
type TwinAuditRow = { address: string; ok: boolean; why: string; bytes?: number; doc?: boolean; moved?: boolean }
/** RES12: a twin body within this many bytes of the transport's cap may have been cut (a cut inside a character, the decoder's replacement): no tolerant proof */
const TWIN_CUT_MARGIN = 8
/** RES12: the most residue tokens / page-adjacent pairs one run keeps for the tolerant path; past either the run loses that path (fail closed), never a shorter list */
const TOLERANT_RUN_MAX_RESIDUE = 20_000
const TOLERANT_RUN_MAX_PAIRS = 50_000
/** RES9: at most this many unproven-words questions per task */
const UNPROVEN_ASK_CAP = 2
/**
 * RES9 (RULED 13 Dec 2026, the team, review of RES8): a web read is "merely unproven" (the only kind that may become a question) when NO session fact of the page was seen: the browser positively says no cookie, no stored data, no saved
 * login, no HTTP sign-in, no client certificate, no credential form submitted, no cross-site redirect; the only thing missing is how the document was loaded (a tab the person had open); and a cookie-less twin, if one was compared, did not differ.
 * Every other unproven page (any session fact, unknown facts, a differing twin) is known private for the run: refusal as before.
 */
export function softUnproven(lab: { label: string; why: string }, f: SiteFacts | undefined, twinSame: boolean | undefined): boolean {
  return lab.label === 'unproven' && lab.why === 'not_a_plain_get' && !!f && f.cookies === false && f.storage === false && f.storedCredential === false && f.httpAuth === false && f.clientCert === false && f.remotePrivate === false && f.credentialSubmitted === false && f.crossSiteRedirect === false && twinSame !== false // RES10: every one of these observed AND false; an unobserved value is never "none"
}

/**
 * EFF-U7 (b3, RULED 14 Dec 2026 by the team): a web read that stays "merely unproven": nobody could prove it public (cookies or stored data held, the cookie-less twin refused or too large, not a plain GET), but the browser positively
 * shows NO sign-in fact of any kind: no stored login, no HTTP authentication, no client certificate, not a private network, no credential form submitted, no cross-site redirect, nobody signed in during the run, an address
 * that came from no private read, nothing private typed into the site, and no twin that DIFFERED. It is still private for words going to another site (a cookie-only signed-in page looks exactly like this): the person is asked.
 */
export function unprovenNoSignIn(lab: { label: string; why: string }, f: SiteFacts | undefined, twinSame: boolean | undefined, twinMild = false): boolean {
  return lab.label === 'unproven' && (lab.why === 'cookies_held' || lab.why === 'storage_held' || lab.why === 'not_a_plain_get' || lab.why === 'facts_incomplete') && !!f && typeof f.cookies === 'boolean' && typeof f.storage === 'boolean' && f.storedCredential === false && f.httpAuth === false && f.clientCert === false && f.remotePrivate === false && f.credentialSubmitted === false && f.crossSiteRedirect === false && f.signedInThisRun !== true && f.addressFromPrivate !== true && f.privateTypedHere !== true && (twinSame !== false || twinMild) // every one observed AND false; EFF-U8: a twin that differs only mildly (twinMild) is no sign-in fact: an unobserved value is never "no sign-in"
}

function sourceKindOf(origin: string, why: string): PrivateSourceKind {
  if (/^mcp:/i.test(origin)) return 'connector'
  if (/^acira:tabs/i.test(origin)) return 'tabs'
  if (/clipboard/i.test(origin)) return 'clipboard'
  if (/^https?:\/\//i.test(origin)) return why === 'address_from_private' ? 'mail_link' : why === 'typed_private_here' ? 'typed_into' : 'page'
  if (/^(?:file|attachment|upload|doc)/i.test(origin) || origin.includes('.')) return 'file'
  return 'other'
}

/** R101 ENGINE3 (S3): id / token pieces of a private text: 5+ characters with a digit (an order number, an invoice, a claim id), e-mail addresses, and whole addresses. Lower case. */
function idPiecesOf(text: string): string[] {
  const out = new Set<string>()
  if (text.length > 2_000_000) return []
  for (const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) out.add(m[0].toLowerCase())
  for (const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9-]{3,}[A-Za-z0-9]/g)) {
    const t = m[0].toLowerCase()
    if (/\d/.test(t) && t.replace(/\D/g, '').length >= 4) {
      out.add(t)
      for (const part of t.split('-')) if (part.length >= 5 && /\d/.test(part)) out.add(part)
    }
  }
  return [...out]
}

/** RES20: the exact address (with its query and #fragment), or undefined when it does not parse */
function hrefOf(url: string): string | undefined {
  try {
    return new URL(url).href
  } catch {
    return undefined
  }
}

/** R101 ENGINE3 (S3): the page's address carries an id / e-mail that a PRIVATE read of the run showed (the order link from a mail, a claim id from a document). */
function addressFromPrivate(url: string, ids: ReadonlySet<string>): boolean {
  if (ids.size === 0) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  let path = u.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    /* raw */
  }
  const values = [...path.split('/'), ...[...u.searchParams.values()], u.hash.slice(1)].map((v) => v.toLowerCase()).filter(Boolean)
  for (const v of values) {
    if (ids.has(v)) return true
    for (const p of idPiecesOf(v)) if (ids.has(p)) return true
  }
  return false
}


function hostnameOf(u: string): string | undefined {
  try {
    return new URL(u).hostname
  } catch {
    return undefined
  }
}

/** A help request's lock (the agent asked the person to act) and any other hold: the old words exactly. The call does NOT wait; the model must not call again. */
/** HB5: the site a tab is on, for "did the agent reach this itself": the registrable domain; a local / private address is told apart by its exact origin. */
const WITHHELD_PAGE = '(a page outside the task: ask the person before using it)'
function siteKeyOf(u: URL): string {
  return isPrivateNetworkUrl(u) ? u.origin : registrableDomain(u.hostname)
}
const HELD_BY_PERSON = 'The user has taken control of this tab. Wait for them to hand control back.'
/** HB1: the person TOOK the tab (Take over / typed in it) while this step waited: the next call on it waits. Never used for a help-request lock. */
const TAKEN_BY_PERSON = 'The person took control of this tab while this step was waiting, so nothing was sent. The task is not over: call the tool again when you are ready; it waits until they hand control back, and then you look at the page again and carry on.'
const IN_FLIGHT_TAKEN_NOTE = 'The person took over this tab while this step was running. The step finished anyway; its effect may or may not be what was meant. Look at the tab again before doing anything else, and use only what the task needs from it.'
const heldText = (lock: TakeoverLock | undefined): string => (lock?.kind === 'user_input' && lock.origin !== 'prompt' ? TAKEN_BY_PERSON : HELD_BY_PERSON)
const PERSON_HOLD_TIMEOUT = 'The person has been in control of this tab for a long time and has not handed it back. Nothing was done. Say so in one plain sentence: what you had done, and what is left to do when they hand the page back.'
const TAB_CLOSED_BY_PERSON = 'The person closed this tab while they were in control, so it is no longer part of the task. Nothing was done on it. Open the page again in a new tab (tabs tool, action open) and carry on with the rest of the task from there; what you did before is still done, do not repeat it.'

const STUCK_MESSAGE =
  'You are repeating the same action without progress, so tool calls are paused. Stop calling tools and answer in plain words: say where you are stuck and what you tried, and what would get you unstuck: a different route (for example reading the page text with grep instead of clicking the same thing, or a different element) or something only the person has (a login, a code, a choice). Ask them for it, and wait for their reply.'

/** The step types or sends something of its own: a group card lists only the other items' names, so such a step always gets its own card. */
function carriesContent(f: ActionFacts): boolean {
  return !!f.text || !!f.fields?.some((x) => !!x.text) || (!!f.connector?.args && f.connector.args !== '{}')
}

/** `shown` (the facts the card was made from) with only the typed values of `next` in place: everything else an approval is bound to stays as the person saw it. */
function withTypedValuesOf(shown: ActionFacts, next: ActionFacts): ActionFacts {
  return {
    ...shown,
    ...(shown.text !== undefined ? { text: next.text } : {}),
    ...(shown.fields ? { fields: shown.fields.map((f, i) => ({ ...f, text: next.fields?.[i]?.text ?? f.text })) } : {}),
  }
}

/** Replace the user-edited text in the call's args (act type/fill/select, or a single-field fill). */
/** GUARD FIX31: the act arguments say the field is cleared first (type with clear: true sets the value, as a fill does) */
function clearOf(args: unknown): boolean {
  return typeof args === 'object' && args !== null && (args as { clear?: unknown }).clear === true
}

/** GUARD FIX27b A: an address on the destination's own site is the person's own words only when it IS the one canonical address (quarantine/egress-facts.ts ownSiteAddressCanonical), byte for byte */
function ownSiteAddressIsCanonical(url: string, ownTexts: readonly string[], registrable: string): boolean {
  const canonical = ownSiteAddressCanonical(url, ownTexts, registrable)
  if (canonical === undefined) return false
  try {
    return new URL(canonical).href === url
  } catch {
    return false
  }
}

function applyEdit(args: unknown, text: string): unknown | undefined {
  if (!isRecord(args)) return undefined
  if (typeof args.text === 'string') return { ...args, text }
  if (Array.isArray(args.fields) && args.fields.length === 1 && isRecord(args.fields[0]) && typeof args.fields[0].text === 'string') {
    return { ...args, fields: [{ ...args.fields[0], text }] }
  }
  return undefined
}
