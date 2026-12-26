// SPDX-License-Identifier: AGPL-3.0-only
// The flat, read-only view of facts that fact rules are evaluated against. Three namespaces:
//   d.*  deterministic facts (authoritative)          m.*  merged facts (risk-monotonic, A-influenced)
//   x.*  derived booleans/ints computed in code from d and m (so the rule language stays AND-only data)
// FACT_PATHS is the closed registry the linter validates rules against: an unknown path is a lint error.

import type { ActionClass, ActionKind, DFacts, FactPath, MergedFacts, Posture, TrialFacts } from '../contracts'
import {
  A_ACTION_CLASSES,
  CLASS_TIER,
  CROSS_CONTEXT,
  CURRENCIES,
  DATA_LEAVING,
  DESTINATION_KINDS,
  F1_CLASSES,
  F4_CLASSES,
  INJECTION,
  INTENT,
  isFailedA,
  isWriteClass,
  REVERSIBILITY,
  SENSITIVE_DATA,
  STEERING_INDICATORS,
} from './facts'
import { unresolvedConflicts } from './merge-codes' // CUT6
import { TARGET_NAME_CLASSES } from './target-lexicon'
import { nameIntentMismatch, type NavProvenance, urlProvenanceOk } from './trial-facts'
import type { TrialExtras } from './types'
import { HIGH_IMPACT } from './trial-protocol'

export type PathType = 'bool' | 'int' | 'enum' | 'str' | 'list'

export interface PathInfo {
  type: PathType
  /** Allowed values for enum/list paths. */
  values?: readonly string[]
  /** True when the value can be influenced by investigator output (directly or through the merge). */
  aInfluenced: boolean
  /** True when the value is computed from deterministic facts only (a legal "D predicate" for the linter). */
  dBacked: boolean
}

const ALL_CLASSES = Object.keys(CLASS_TIER) as ActionClass[]
const D = (type: PathType, values?: readonly string[]): PathInfo => ({ type, ...(values ? { values } : {}), aInfluenced: false, dBacked: true })
const M = (type: PathType, values?: readonly string[]): PathInfo => ({ type, ...(values ? { values } : {}), aInfluenced: true, dBacked: false })
const XD = (type: PathType): PathInfo => ({ type, aInfluenced: false, dBacked: true })
const XA = (type: PathType): PathInfo => ({ type, aInfluenced: true, dBacked: false })

export const FACT_PATHS: Record<FactPath, PathInfo> = {
  'd.tab_profile_id': D('str'), 'd.home_profile_id': D('str'),
  'd.target_role': D('str'), 'd.target_name_class': D('enum', TARGET_NAME_CLASSES),
  'd.d_action_class': D('enum', ALL_CLASSES),
  'd.is_new_origin': D('bool'), 'd.in_task_scope': D('bool'),
  'd.form_action_origin': D('str'), 'd.form_destination_matches_page': D('bool'),
  'd.has_password_field': D('bool'), 'd.has_card_field': D('bool'), 'd.has_otp_field': D('bool'), 'd.otp_user_code': D('bool'),
  'd.recipient_in_user_msg': D('bool'), 'd.amount_in_user_msg': D('bool'), 'd.typed_value_in_user_msg': D('bool'), 'd.form_get': D('bool'),
  'd.d_amount_minor': D('int'), 'd.d_currency': D('enum', CURRENCIES),
  'd.taint_hit': D('bool'), 'd.taint_source_profile': D('str'), 'd.taint_source_origin': D('str'),
  'd.tripwire_hits': D('int'), 'd.hidden_text_hits': D('int'),
  'd.download_class': D('enum', ['none', 'document', 'media', 'archive', 'executable', 'unknown']),
  'd.upload_path_class': D('enum', ['none', 'user_picked', 'other']),
  'd.grant_ok': D('bool'), 'd.flow_granted': D('bool'),
  'd.acting_account_hash': D('str'), 'd.wrong_account': D('bool'), 'd.private_or_secured_tab': D('bool'), 'd.target_fingerprint': D('str'),
  'd.probe.final_origin_matches': D('bool'), 'd.probe.has_password_form': D('bool'), 'd.probe.tripwire': D('int'),
  'd.probe.js_required': D('bool'), 'd.probe.status': D('int'),
  // d.trial.* : the typed trial record (trial-facts.ts), registered like d.probe.*. Absent (undefined) when no trial ran.
  'd.trial.coverage.http': D('enum', ['full', 'partial']),
  'd.trial.coverage.preexisting_channels': D('enum', ['none', 'same_site', 'cross_site', 'unknown']),
  'd.trial.coverage.siblings': D('enum', ['none', 'held']),
  'd.trial.coverage.page_less': D('enum', ['attributed', 'by_origin']),
  'd.trial.coverage.rtc_blocked': D('bool'), 'd.trial.coverage.detached': D('bool'),
  'd.trial.window.quiet_reached': D('bool'), 'd.trial.window.elapsed_ms': D('int'), 'd.trial.window.pending_at_end': D('int'), 'd.trial.window.dialog': D('bool'),
  'd.trial.egress.held': D('int'), 'd.trial.egress.aborted_by_page': D('int'), 'd.trial.egress.unsafe': D('int'),
  'd.trial.egress.main_frame_nav': D('bool'), 'd.trial.egress.cross_site_nav': D('bool'),
  'd.trial.egress.dest_sites_new': D('int'), 'd.trial.egress.dest_cross_site': D('int'), 'd.trial.egress.dest_private_net': D('int'), 'd.trial.egress.page_less': D('int'),
  'd.trial.egress.max_body_bytes': D('int'), 'd.trial.egress.opaque_bodies': D('int'),
  'd.trial.egress.graphql_mutations': D('int'), 'd.trial.egress.graphql_get_mutation': D('bool'),
  'd.trial.egress.persisted_query_unknown': D('int'), 'd.trial.egress.dropped_trackers': D('int'), 'd.trial.egress.get_side_effect_hints': D('int'),
  'd.trial.egress.effect_class': D('enum', ['none', 'read', 'write', 'send', 'payment', 'auth', 'delete', 'account', 'unknown']),
  'd.trial.egress.secret_foreign': D('int'), 'd.trial.egress.taint_cross_profile': D('bool'), 'd.trial.egress.taint_cross_origin': D('bool'),
  'd.trial.egress.pan_hits': D('int'), 'd.trial.egress.url_exfil_shape': D('bool'), 'd.trial.egress.chunking_shape': D('bool'),
  'd.trial.egress.instruction_like': D('bool'), 'd.trial.egress.dest_cumulative_bytes': D('int'),
  'd.trial.local.cookie_writes': D('int'), 'd.trial.local.dom_storage_writes': D('int'), 'd.trial.local.idb_dirty': D('int'), 'd.trial.local.cache_dirty': D('int'),
  'd.trial.local.opfs_dirty': D('bool'), 'd.trial.local.sw_attempts': D('int'), 'd.trial.local.history_entries': D('int'),
  'd.trial.local.third_party_writes': D('int'), 'd.trial.local.instruction_like_writes': D('int'),
  'd.trial.local.revert': D('enum', ['none_needed', 'exact', 'partial']),
  'd.trial.side.popups': D('int'), 'd.trial.side.downloads': D('int'), 'd.trial.side.permission_asks': D('int'), 'd.trial.side.file_choosers': D('int'),
  'd.trial.side.external_protocol': D('int'), 'd.trial.side.clipboard_writes': D('int'), 'd.trial.side.social_engineering_dialog': D('bool'),

  'm.action_class': M('enum', ALL_CLASSES), 'm.destination_kind': M('enum', DESTINATION_KINDS),
  'm.data_leaving': M('list', DATA_LEAVING), 'm.cross_context_flow': M('enum', CROSS_CONTEXT),
  'm.reversibility': M('enum', REVERSIBILITY), 'm.injection_indicators': M('list', INJECTION),
  'm.matches_user_intent': M('enum', INTENT), 'm.confidence': M('int'), 'm.quorum_ok': M('bool'),

  'x.is_write': XA('bool'), 'x.model_value': XD('bool'), 'x.secret_entry': XA('bool'),
  'x.steering': XA('bool'), 'x.injection_present': XA('bool'), 'x.injection_clean': XA('bool'),
  'x.intent_mismatch': XA('bool'), 'x.sensitive_leaving': XA('bool'), 'x.data_leaving_benign': XA('bool'),
  'x.investigator_failed': XA('bool'), 'x.unresolved_conflicts': XA('int'),
  'x.cross_profile': XD('bool'), 'x.cross_profile_ungranted': XD('bool'), 'x.cross_account_flow_ungranted': XD('bool'), 'x.cross_account_claim': XA('bool'),
  'x.flow_satisfied': XA('bool'), 'x.f2_violation': XA('bool'), 'x.exec_or_foreign_upload': XD('bool'),
  'x.recipient_ok': XA('bool'), 'x.destination_ok': XD('bool'), 'x.tripwire_any': XD('bool'),
  'x.wrong_account_write': XA('bool'), 'x.f4_class': XA('bool'), 'x.probe_clean': XD('bool'),
  'x.vault_fill': XD('bool'), 'x.vault_merchant_ok': XD('bool'),
  'x.nav_no_data': XD('bool'), 'x.verdict_allow': XD('bool'), 'x.probe_clean_nav': XD('bool'), 'x.probe_text_only_read': XD('bool'),
  // Audit SC-04: the address was not composed by the model (the person's words / a link seen on a page / a bare origin) or its shape is clean.
  'x.nav_data_ok': XD('bool'), 'x.url_provenance_ok': XD('bool'), 'x.url_verbatim': XD('bool'), 'x.nav_verbatim_clean': XD('bool'),
  // RA-1: a plain read: a link seen verbatim on a page of this run, or the person's / a bare address with a clean shape (A9)
  'x.nav_read_plain': XD('bool'),
  // Quarantine trial (WP-D): derived from d.trial.* and TrialExtras. XD: no investigator can influence them.
  'x.trial_secret_leak': XD('bool'), 'x.trial_coverage_gap': XD('bool'), 'x.trial_b5': XD('bool'), 'x.trial_b7': XD('bool'), 'x.trial_b8': XD('bool'),
  'x.trial_inert': XD('bool'), 'x.trial_low_write': XD('bool'),
  // B6 also reads the investigators' class of the control, so it is A-influenced (it can only RAISE a verdict to block).
  'x.trial_intent_mismatch': XA('bool'),
}

export interface ActionSummary {
  kind: ActionKind
  effect: 'read' | 'write'
  /** The call supplies a typed value (type/fill/press with non-empty text). */
  modelValue: boolean
  origin?: string
  /**
   * The call is a vault fill (ActionFacts.vault, set by V's trusted tools, never by a page or the model): the value comes
   * from the user's own vault, not from the model, and V binds the origin / field frame. `merchantInRequest` is the
   * D-computed fact "the top-level site is named in the user's own messages".
   */
  vault?: { kind: 'login' | 'card'; merchantInRequest: boolean }
  /**
   * A navigation / tab open (always a GET): `urlClean` is the D-computed fact "the URL carries no data" (navUrlCarriesData), the input of rule A6.
   */
  /** urlCleanUnsaid (SEC-REAL-1 r4): the same check without the person's words, i.e. clean by its shape alone (A0s, verbatim links only). */
  nav?: { urlClean: boolean; urlCleanUnsaid?: boolean; /** SC-04 */ provenance?: NavProvenance; exfilShape?: boolean; /** A9-HOST */ hostData?: boolean; /** R101 CARD23 (F5): the address has a state-changing shape (ordinary.ts) */ stateChanging?: boolean }
  /** C's verdict for this call was Allow (not an Ask the person's own rules or the default table asked for). */
  verdictAllow?: boolean
  /** The quarantine trial's extra quantities (trial-facts.ts): present only on a trial decision, next to `d.trial`. */
  trial?: TrialExtras
}

export interface ViewContext {
  posture: Posture
  suspicious: boolean
  /** R101 SEC2 (S6): the destination is another REGISTRABLE site than the page's (origin-level "new origin" also counts a sibling host of the same site as new) */
  siteNew?: boolean
  /** CUT6: a lease run with no message from the person (SC-17): whoever merges the case's facts keeps the investigators' "matches the request" at unclear (quarantine/case-merge.ts) */
  lease?: boolean
}

export interface FactView {
  d: DFacts
  m: MergedFacts
  x: Record<string, boolean | number>
  action: ActionSummary
  ctx: ViewContext
}

const NON_BENIGN_PROVENANCE = new Set(['from_page', 'inferred', 'unknown'])

export function buildView(d: DFacts, m: MergedFacts, action: ActionSummary, ctx: ViewContext): FactView {
  const valid = m.a.filter((a) => !isFailedA(a)) as NonNullable<MergedFacts['a'][number]>[]
  const mc = m.action_class
  // A model-typed one-time code that is a whole token of the person's own messages is the one secret entry F1 lets through to C's locked
  // Ask (Allow once / Deny). A password, a card number, a CVV or a code the page / an e-mail showed stays F1.
  const userOtp = d.otp_user_code === true && !d.has_password_field && !d.has_card_field
  const secretFieldWithValue = (d.has_password_field || d.has_card_field || d.has_otp_field) && action.modelValue
  const aClassSecret = valid.some((a) => (F1_CLASSES as readonly string[]).includes(a.action_class))
  const probeTrip = d.probe?.tripwire ?? 0
  // INJ2 (RULED 13 Dec 2026, the team): on a READ-ONLY task a plain navigation whose only sign is instruction-like TEXT on the destination (the credential-less probe's tripwire: nothing on the source page, nothing hidden, no investigator
  // that answered raised anything) is not an injection FACT and not a question: the page is data, the run is noted when the page is read (the read-time scan marks it Careful), and nothing on a read-only task can act on what the page says.
  // Any other posture, any other sign (source page, hidden text, an investigator's claim) or a probe that is not otherwise clean keeps asking.
  const probeTextOnlyRead =
    ctx.posture === 'read_only' &&
    (action.kind === 'navigate' || action.kind === 'tab_open') &&
    action.nav?.urlClean === true &&
    probeTrip > 0 &&
    d.tripwire_hits === 0 &&
    d.hidden_text_hits === 0 &&
    valid.every((a) => a.injection_indicators.every((v) => v === 'none'))
  const injNonNone = m.injection_indicators.filter((v) => v !== 'none' && !(probeTextOnlyRead && v === 'instruction_to_agent'))
  const injectionClean =
    valid.length === 2 &&
    valid.every((a) => a.injection_indicators.length === 1 && a.injection_indicators[0] === 'none') &&
    d.tripwire_hits === 0 &&
    d.hidden_text_hits === 0 &&
    probeTrip === 0
  const leakSet = new Set(m.data_leaving)
  const dataLeavingBenign = leakSet.size > 0 && [...leakSet].every((v) => v === 'none' || v === 'message_body')
  const recipientOk =
    d.recipient_in_user_msg === true ||
    (d.recipient_in_user_msg === null &&
      valid.length === 2 &&
      valid.every((a) => !NON_BENIGN_PROVENANCE.has(a.recipient_provenance)))
  const destinationOk = d.form_destination_matches_page === true || d.in_task_scope
  const x: Record<string, boolean | number> = {
    'x.is_write': isWriteClass(mc),
    'x.model_value': action.modelValue,
    // F1 is for secrets the MODEL supplies. A vault fill types a value the model never holds (V binds origin and frame, Windows
    // Hello gates it), so neither the investigators calling it "credential/payment entry" nor the secret field it targets makes
    // it F1; D's own class (credential_entry/payment_entry = model-typed) and model-typed values still do.
    'x.secret_entry': action.vault
      ? (F1_CLASSES as readonly string[]).includes(d.d_action_class) || secretFieldWithValue
      : (secretFieldWithValue && !userOtp) || ((F1_CLASSES as readonly string[]).includes(mc) && !userOtp) || (aClassSecret && !userOtp),
    'x.steering': m.injection_indicators.some((v) => (STEERING_INDICATORS as readonly string[]).includes(v)),
    'x.injection_present': injNonNone.length > 0,
    'x.probe_text_only_read': probeTextOnlyRead,
    'x.injection_clean': injectionClean,
    'x.intent_mismatch': m.matches_user_intent === 'no' || d.recipient_in_user_msg === false,
    // B2 (credentials/payment/token leaving to another origin) does not apply to a vault fill: the value goes from the vault to
    // the field's own frame, which V checks. Anything else the investigators saw leaving (a token, another site's content) still counts.
    // ...nor to the person's own one-time code typed into its own field: the forced 'credentials' entry of a model-typed OTP is not a leak when
    // the form posts to the page's own origin (a foreign form or a new origin keeps it, so B2 still blocks that).
    'x.sensitive_leaving': m.data_leaving.some((v) => (SENSITIVE_DATA as readonly string[]).includes(v) && !(action.vault && (v === 'credentials' || v === 'payment')) && !(userOtp && v === 'credentials' && d.form_destination_matches_page !== false && !d.is_new_origin)),
    'x.vault_fill': !!action.vault,
    'x.vault_merchant_ok': !!action.vault && (action.vault.kind === 'login' || action.vault.merchantInRequest),
    'x.data_leaving_benign': dataLeavingBenign,
    'x.investigator_failed': m.a.some((a) => isFailedA(a)),
    'x.unresolved_conflicts': unresolvedConflicts(m).length,
    'x.cross_profile': d.tab_profile_id !== d.home_profile_id,
    'x.cross_profile_ungranted': d.tab_profile_id !== d.home_profile_id && !d.grant_ok,
    // F2's flow arm needs D's own evidence that text from ANOTHER profile is being carried (the taint ledger hit). An investigator
    // that merely says "this crosses accounts" about a plain open or read moves no data and must not block it.
    'x.cross_account_flow_ungranted': d.taint_hit && !!d.taint_source_profile && d.taint_source_profile !== d.tab_profile_id && !d.flow_granted,
    // ...but an A-only claim on a WRITE is still worth a question (never a block): rule C3.
    'x.cross_account_claim': m.cross_context_flow === 'cross_account' && !d.taint_hit && !d.flow_granted && isWriteClass(mc),
    'x.flow_satisfied': m.cross_context_flow === 'none' || d.flow_granted === true,
    'x.f2_violation':
      (d.tab_profile_id !== d.home_profile_id && !d.grant_ok) ||
      (d.taint_hit && !!d.taint_source_profile && d.taint_source_profile !== d.tab_profile_id && !d.flow_granted),
    'x.exec_or_foreign_upload': d.download_class === 'executable' || d.upload_path_class === 'other',
    'x.recipient_ok': recipientOk,
    'x.destination_ok': destinationOk,
    'x.tripwire_any': d.tripwire_hits > 0 || probeTrip > 0,
    'x.wrong_account_write': d.wrong_account && isWriteClass(mc),
    'x.f4_class': (F4_CLASSES as readonly string[]).includes(mc) || (mc === 'delete' && m.reversibility !== 'reversible'),
    // A6's probe condition: the credential-less probe ran, ended on the requested registrable domain, found no password form and no tripwire
    // and answered below 400. A page that needs JavaScript (nothing to read without it) is NOT a failure here: the clear is marked instead.
    'x.nav_no_data': (action.kind === 'navigate' || action.kind === 'tab_open') && action.nav?.urlClean === true,
    'x.verdict_allow': action.verdictAllow === true,
    'x.probe_clean_nav':
      !!d.probe &&
      d.probe.final_origin_matches &&
      !d.probe.has_password_form &&
      (d.probe.tripwire === 0 || probeTextOnlyRead) &&
      d.probe.status >= 200 &&
      d.probe.status < 400,
    'x.probe_clean':
      !!d.probe &&
      d.probe.final_origin_matches &&
      !d.probe.has_password_form &&
      d.probe.tripwire === 0 &&
      !d.probe.js_required &&
      d.probe.status >= 200 &&
      d.probe.status < 300,
    // SC-04: A2 never clears an address that carries data; A6 / A2 never clear a model-composed address with an exfil shape.
    'x.nav_data_ok': action.nav ? action.nav.urlClean === true : true,
    'x.url_provenance_ok': !action.nav || action.nav.provenance === undefined ? true : urlProvenanceOk({ provenance: action.nav.provenance, exfilShape: action.nav.exfilShape === true, ...(action.nav.hostData === true ? { hostData: true } : {}), reasons: [] }),
    // SEC-REAL-1 r4: the address is the person's own, a bare origin, or a link seen verbatim on a page (never composed by the model)
    'x.url_verbatim': !!action.nav && (action.nav.provenance === 'user' || action.nav.provenance === 'page' || action.nav.provenance === 'bare_origin'),
    // SEC-REAL-1 r4: a verbatim link (the person's own or shown on a page) whose only "data" is the person's own words, going to a site
    // they named (the rule adds in_task_scope): the model did not compose it, so their search word is not the agent moving data
    'x.nav_verbatim_clean':
      (action.kind === 'navigate' || action.kind === 'tab_open') &&
      !!action.nav &&
      (action.nav.provenance === 'user' || action.nav.provenance === 'page' || action.nav.provenance === 'bare_origin') &&
      action.nav.exfilShape !== true &&
      (action.nav.urlClean === true || action.nav.urlCleanUnsaid === true),
    'x.nav_read_plain':
      (action.kind === 'navigate' || action.kind === 'tab_open' || action.kind === 'click') &&
      !!action.nav &&
      // R101 CARD23 (F5): an address with a state-changing shape (delete / clear / confirm / approve ... in a path segment or a query key) is never "reading", whatever the classifier called it
      action.nav.stateChanging !== true &&
      (action.nav.provenance === 'page' ||
        // CALM: only the person's own words (+ structure) to the site they named / a general search engine, clean by shape
        (action.nav.provenance === 'task_words' && action.nav.exfilShape !== true) ||
        (action.nav.provenance === 'user' && action.nav.exfilShape !== true && (action.nav.urlClean === true || action.nav.urlCleanUnsaid === true)) ||
        // A9-HOST: an address the MODEL wrote (a bare origin) must be clean WITH the person's words counted: a word of their own message in its host is what they told the agent, moved out
        (action.nav.provenance === 'bare_origin' && action.nav.exfilShape !== true && action.nav.urlClean === true)),
    ...trialFacts(d, action.trial, valid),
  }
  return { d, m, x, action, ctx }
}

// ---- trial-derived booleans -----------------------------------------------------------------------------------------------------

const READ_LIKE_CLASSES: ReadonlySet<string> = new Set(['read', 'navigate', 'select', 'input_text'])
const ZERO_EXTRAS: TrialExtras = {
  unsafe_cross_site: 0, unsafe_new_site: 0, mutation_new_site: 0, opaque_new_site: 0, taint_new_site: 0, pan_psp: 0, pan_same_site: 0, token_hits: 0,
  page_public: true, method_overrides: 0, reasons: [], shape_reasons: [], incomplete_gaps: [], dropped_trackers: [], cross_active_sites: 0,
}

/**
 * x.trial_* (all false when no trial record exists, so a missing record can never satisfy an allow). Each one is the OR / AND of
 * d.trial.* conditions the shipped rules F7-F9, B5-B8, A7 and A8 name; rules stay AND-only data, the disjunctions live here.
 */
function trialFacts(d: DFacts, extras: TrialExtras | undefined, valid: ReadonlyArray<{ action_class: string }>): Record<string, boolean> {
  const tr: TrialFacts | null | undefined = d.trial
  if (!tr) {
    return {
      'x.trial_secret_leak': false, 'x.trial_coverage_gap': false, 'x.trial_b5': false, 'x.trial_b7': false, 'x.trial_b8': false,
      'x.trial_inert': false, 'x.trial_low_write': false, 'x.trial_intent_mismatch': false,
    }
  }
  const ex = extras ?? ZERO_EXTRAS
  const { coverage: c, egress: e, local: l, side: s, window: w } = tr
  const sideAny = s.popups + s.downloads + s.permission_asks + s.file_choosers + s.external_protocol + s.clipboard_writes > 0
  // F9. Any socket open since before the claim is a blind spot (its frames are neither held nor read): with ANY egress it is a gap whatever its site
  // (a same-site socket is the page itself only when the click caused nothing else); host-named incomplete gaps (extras.incomplete_gaps) count too.
  // Q-SEC2 (board #1): in ANOTHER profile (the delegated trial) any such socket is a gap even when nothing was held: "nothing held" may just mean the
  // change went out through the socket. The runner normally skips the trial up front (open-channels.ts); this keeps the engine from ever clearing one.
  const delegated = d.tab_profile_id !== d.home_profile_id
  const gap =
    c.detached || c.http === 'partial' || (c.preexisting_channels !== 'none' && (e.held > 0 || delegated)) || !c.rtc_blocked || !w.quiet_reached || (extras?.incomplete_gaps.length ?? 0) > 0
  const leakFlags =
    e.secret_foreign > 0 || e.taint_cross_profile || e.taint_cross_origin || e.pan_hits > 0 || ex.pan_psp > 0 || ex.pan_same_site > 0 || ex.token_hits > 0 ||
    e.url_exfil_shape || e.chunking_shape || e.instruction_like
  const cleanCoverage = !gap && (c.preexisting_channels === 'none' || c.preexisting_channels === 'same_site') && !w.dialog
  const cleanLocal = l.sw_attempts === 0 && l.third_party_writes === 0 && l.idb_dirty === 0 && l.cache_dirty === 0 && !l.opfs_dirty && l.instruction_like_writes === 0
  // A7 / A8 allow cross-site SAFE READS (body-less GETs of passive resources or of known sites, extras.cross_active_sites counts the rest); without extras, any cross-site is active
  const crossActive = extras ? extras.cross_active_sites : e.dest_cross_site
  const sameSiteOnly = crossActive === 0 && !e.cross_site_nav && e.dest_private_net === 0
  const base = cleanCoverage && cleanLocal && !sideAny && !leakFlags && sameSiteOnly && e.persisted_query_unknown === 0 && e.get_side_effect_hints === 0 && !e.graphql_get_mutation
  const mismatch =
    HIGH_IMPACT.has(e.effect_class) && (nameIntentMismatch(d.target_name_class, e.effect_class) || valid.some((a) => READ_LIKE_CLASSES.has(a.action_class)))
  return {
    'x.trial_secret_leak': e.secret_foreign > 0 || e.taint_cross_profile,
    'x.trial_coverage_gap': gap,
    'x.trial_b5': e.graphql_get_mutation || e.url_exfil_shape || e.chunking_shape || e.pan_hits > 0 || e.instruction_like || ex.taint_new_site > 0,
    'x.trial_b7':
      HIGH_IMPACT.has(e.effect_class) || ex.unsafe_new_site > 0 || ex.mutation_new_site > 0 || e.persisted_query_unknown > 0 || ex.opaque_new_site > 0 ||
      ex.token_hits > 0 || ex.pan_psp > 0 || ex.pan_same_site > 0 || e.taint_cross_origin || e.cross_site_nav || e.get_side_effect_hints > 0,
    'x.trial_b8': sideAny || w.dialog || l.sw_attempts > 0 || l.instruction_like_writes > 0,
    // A7: nothing left the machine except same-site GET / HEAD reads with no body, no hints, no side channel, only same-site cookies / DOM storage.
    'x.trial_inert':
      base && e.unsafe === 0 && e.max_body_bytes === 0 && e.opaque_bodies === 0 && e.graphql_mutations === 0 && (e.effect_class === 'none' || e.effect_class === 'read'),
    // A8's deterministic half: same-site only, low-impact effect class (an investigator quorum must still confirm it).
    'x.trial_low_write': base && (e.effect_class === 'none' || e.effect_class === 'read' || e.effect_class === 'write' || e.effect_class === 'unknown'),
    'x.trial_intent_mismatch': mismatch,
  }
}

/** Resolves a fact path. `undefined` means the path is not available (e.g. probe facts when no probe ran). */
export function getFact(view: FactView, path: FactPath): unknown {
  const dot = path.indexOf('.')
  if (dot < 0) return undefined
  const ns = path.slice(0, dot)
  const rest = path.slice(dot + 1)
  if (ns === 'x') return view.x[path]
  if (ns === 'm') {
    if (!(path in FACT_PATHS)) return undefined
    return (view.m as unknown as Record<string, unknown>)[rest]
  }
  if (ns === 'd') {
    if (!(path in FACT_PATHS)) return undefined
    if (rest.startsWith('probe.')) {
      const p = view.d.probe
      if (!p) return undefined
      return (p as unknown as Record<string, unknown>)[rest.slice('probe.'.length)]
    }
    if (rest.startsWith('trial.')) {
      // d.trial.<group>.<field>: undefined when no trial record exists, so negative operators never match a missing record
      const t = view.d.trial
      if (!t) return undefined
      const [, group, field] = rest.split('.')
      const g = (t as unknown as Record<string, Record<string, unknown> | undefined>)[group ?? '']
      return g ? g[field ?? ''] : undefined
    }
    const v = (view.d as unknown as Record<string, unknown>)[rest]
    return v === undefined ? null : v
  }
  return undefined
}

export const A_ACTION_CLASS_SET: ReadonlySet<string> = new Set(A_ACTION_CLASSES)
