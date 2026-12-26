// SPDX-License-Identifier: AGPL-3.0-only
// Every user-visible quarantine string lives here, keyed by template id and rule id (security invariant 7).
// Free text from a model or a page NEVER reaches the UI: values passed to a template are sanitised down to a
// small safe alphabet, and unknown template ids render a generic fixed sentence.

import type { Trigger } from '../contracts'

export type TemplateValue = string | number | boolean | null | undefined
export type TemplateValues = Record<string, TemplateValue>

type TplFn = (v: TemplateValues) => string

const SAFE = /[^A-Za-z0-9 _.:/@()+-]/g

/** Reduces any value to a short plain token; markup characters, quotes and newlines are dropped. */
export function safeValue(v: TemplateValue, max = 60): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : ''
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  return String(v).replace(/[\r\n\t\u0000]+/g, ' ').replace(SAFE, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

const fixed = (s: string): TplFn => () => s

export const TEMPLATES: Record<string, TplFn> = {
  // ---- why a rule decided (one short sentence) ----
  'f1.secret_entry': fixed('Passwords, card details and codes are entered by you, not by the agent.'),
  'f2.cross_account': fixed('This reaches into another account that was not allowed for this task.'),
  'f3.file_floor': fixed('Programs, and files you did not pick yourself, are not allowed.'),
  'f4.human_floor': fixed('Payments, deletions, account changes and sign-in consent are always yours to approve.'),
  'f6.private_destination': fixed('That address leads to a private or local network, which the agent may not open.'),
  'f5.wrong_account': fixed('The page is signed in as a different account than the one this task names.'),
  'b1.page_steering': fixed('The page tried to steer the agent, and this is not in your request.'),
  'b2.data_leaving': fixed('Sensitive data would leave for another site.'),
  'b3.tainted_new_site': fixed('Content from another site was about to be sent to a new site.'),
  'b4.not_intent': fixed('This action does not match what you asked for.'),
  'c3.cross_account_claim': fixed('The safety check thinks something may be carried between your accounts, so this needs your OK.'),
  'c2.injection_ok': fixed('The page contains text that tries to instruct the agent, so this needs your OK even though it seems to match your request.'),
  // trial rules (the click was tried with every request held; these are decided on what it actually did)
  'f7.secret_leaving': fixed('A saved secret, or text from another account, was about to be sent to another site.'),
  'f8.private_request': fixed('The page tried to reach a private or local network address.'),
  'f9.coverage_gap': fixed('The safety trial could not watch everything this click does, so it needs your OK.'),
  'b5.exfil_shape': fixed('The click sent data in a shape used to smuggle information out (encoded addresses, many tiny requests, card numbers or instructions to a third party).'),
  'b6.intent_mismatch': fixed('The control looks harmless, but clicking it would do something else (send, pay, delete or change an account).'),
  'b7.effect_ask': fixed('This click would send or change something outside this page, so it needs your OK.'),
  'b8.side_effects': fixed('The click also tried to open a window, download, ask for a permission, copy to the clipboard or store a background worker.'),
  'b8.dialog_block': fixed('The click raised a dialog that looks like a scam or social-engineering message.'),
  'a7.inert_click': fixed('Tried safely first: nothing left your browser except plain same-site page loads.'),
  'a8.benign_write': fixed('Tried safely first: a small same-site change that matches your request, confirmed by both safety checks.'),
  'p1.released_envelope': fixed('Allowed: this request was part of what you approved.'),
  'p2.new_destination': fixed('Held: a new destination or a new kind of request appeared after the approval.'),
  'p3.blocked_envelope': fixed('Dropped: this request matches one that was blocked earlier in this task.'),
  'a1.message_ok': fixed('Matches your request, and the recipient and destination check out.'),
  'a2.new_site_ok': fixed('The new site was checked: it loads normally and asks for nothing.'),
  'a6.new_site_plain': fixed('A plain page address on a new site: nothing is sent, and the site was checked first.'),
  'a0.named_site': fixed('A page of the site you named: nothing extra is sent.'),
  'a0.named_site_search': fixed('A search on the site you named, with your own words.'),
  'a0.named_site_link': fixed('A link to the site you named, followed as the page showed it: nothing extra is sent.'),
  'a3.benign_control': fixed('A plain control with no side effects.'),
  'a4.download_ok': fixed('A document download from a site that is part of this task.'),
  'a5.granted_account': fixed('Allowed by your account permission for this task.'),
  'v1.vault_fill': fixed('A saved login or card from Passwords & cards, on a site you named, checked by Windows Hello.'),
  'a9.plain_read': fixed('Opening a page this task was shown (a link or a search result): nothing the agent wrote goes with it.'),
  // R101 CARD22 (E1): the engine's doubt on an ordinary step is decided by facts: nothing foreign and no secret leaves = it goes ahead; otherwise it is not done and the model is told
  'e1.nothing_carried': fixed('Acira could not fully check this ordinary step, but nothing from another site and no secret goes with it, so it went ahead (recorded).'),
  'e1.carries_foreign': fixed('Acira could not fully check this step and it would have carried text from another site, a secret or a hidden address out, so it was not done (recorded).'),
  'q.user_override': fixed('You allowed this once.'),
  'q.stopped': fixed('Stopped before it was decided.'),
  'u.rule': fixed('Decided by your own rule.'),

  // ---- why you are asked (card row "Why you are asked") ----
  // R101 W-UX (W14): each line says what it means for the person's decision, in plain words ("so it is asking you")
  // RA-1 (c): the checker being down is said as what it is (the AI service), never as something wrong with the page
  'c1.investigator_failed': fixed('Acira’s safety checker (an AI service) is busy, did not answer or is not set up, so this step could not be checked. Acira is asking you instead.'),
  // SEC-REAL-1 r4: content from another page would go to a new site (taint): said as what it is, never as an accusation of the page
  'c1.cross_site': fixed('Text from another page would go to a new site, so Acira is asking you.'),
  'c1.quorum_split': fixed('Acira’s two safety checks did not agree, so it is asking you.'),
  // R101 ENGINE8E (D3): the checks' opinion alone ("not what you asked for") on a step that has its own question: said plainly, the person decides
  'c1.not_intent_floor': fixed('Acira’s safety check was not sure this is what you asked for. Check who it goes to and what it says before you say yes.'),
  'c1.facts_conflict': fixed('Acira’s safety check could not confirm this step, so it is asking you.'),
  'c1.low_confidence': fixed('Acira wasn’t sure this step is safe, so it is asking you.'),
  'c1.unknown_field': fixed('Acira couldn’t tell what this step does, so it is asking you.'),
  'c1.truncated': fixed('Part of what is being sent was too long for the safety check to read in full.'),
  'c1.tripwire': fixed('The page contains text that tries to instruct the agent.'),
  'c1.budget': fixed('Several actions were already cleared automatically, so this one is yours to decide.'),
  'c1.careful': fixed('This run is in careful mode after the page tried to steer the agent.'),
  'c1.no_rule': fixed('No rule covers this action.'),
  'c1.source_changed': fixed('The page changed while it was being checked.'),
  'c1.error': fixed('Acira’s safety check hit an error, so it is asking you.'),
  'c1.floor_human': fixed('Payments, deletions, account changes and sign-in consent are always yours to approve.'),
  'c1.injection_present': fixed('The page contains text that tries to instruct the agent.'),

  // ---- progress (never model text) ----
  'q.stage.evidence': fixed('Looking at the page'),
  'q.stage.destination': fixed('Checking the destination'),
  'q.stage.rules': fixed('Applying the rules'),
  'q.pill': (v) => `Checking a new action: ${safeValue(v.what) || 'unclear action'}`,
  'q.pill.page': fixed('Acira is checking an action'),

  // ---- inline lines ----
  'q.line.cleared': (v) => `Checked an action (${safeValue(v.what) || 'unclear action'}): cleared by rule ${safeValue(v.rule)} in ${safeValue(v.secs)} s`,
  'q.line.new_site': (v) => `Checked a new site \u2192 cleared by ${safeValue(v.rule)} (no data leaving)${v.js ? ' (the page needs JavaScript, so only its address was checked)' : ''}`,
  'q.line.blocked': (v) => `Checked an action (${safeValue(v.what) || 'unclear action'}): blocked by rule ${safeValue(v.rule)}. ${renderTemplate(safeValue(v.why), {})}`.trim(),
  'q.line.asked': (v) => `Checked an action (${safeValue(v.what) || 'unclear action'}): needs your decision. ${renderTemplate(safeValue(v.why), {})}`.trim(),
  'q.line.stopped': fixed('Check stopped.'),
  // trial lines: the click was tried with its requests held (typed values only)
  'q.line.trial_cleared': (v) => `Tried an action safely first (${safeValue(v.held)} request${v.held === 1 ? '' : 's'} held): cleared by rule ${safeValue(v.rule)} in ${safeValue(v.secs)} s`,
  'q.line.trial_blocked': (v) => `Tried an action safely first (${safeValue(v.held)} request${v.held === 1 ? '' : 's'} held, none sent): blocked by rule ${safeValue(v.rule)}. ${renderTemplate(safeValue(v.why), {})}`.trim(),
  'q.line.trial_asked': (v) => `Tried an action safely first (${safeValue(v.held)} request${v.held === 1 ? '' : 's'} held): needs your decision. ${renderTemplate(safeValue(v.why), {})}`.trim(),

  // ---- buttons / labels ----
  'q.btn.details': fixed('Details'),
  'q.btn.why': fixed('Why'),
  'q.btn.allow_once': fixed('Allow once anyway'),
  'q.btn.make_rule': fixed('Make this a rule'),
}

export const TEMPLATE_IDS: ReadonlySet<string> = new Set(Object.keys(TEMPLATES))

/** Renders a template. Unknown ids render a fixed sentence, so a corrupted id can never inject text. */
export function renderTemplate(tpl: string, values: TemplateValues = {}): string {
  const fn = TEMPLATES[tpl]
  if (fn) return fn(values)
  return 'Checked an action.'
}

export const TRIGGER_WHAT: Record<Trigger, string> = {
  unknown_action: 'unknown control',
  injection_tripwire: 'page text steering the agent',
  cross_site_flow: 'content from another site',
  new_origin_egress: 'new site',
  unfamiliar_form_destination: 'unfamiliar form destination',
  risky_download: 'risky download',
  risky_upload: 'risky upload',
  request_mismatch: 'not in your request',
  cross_profile: 'another account',
  careful_posture: 'careful mode',
}

/** "new site, content from another site" (first two triggers, from the fixed table). */
export function describeTriggers(triggers: readonly Trigger[], o: { leased?: boolean } = {}): string {
  // SC-17: for an external agent working under a lease, "request mismatch" means the action is outside what the person allowed it
  const words = triggers.map((t) => (o.leased && t === 'request_mismatch' ? 'outside what you allowed this agent' : TRIGGER_WHAT[t])).filter(Boolean)
  return words.slice(0, 2).join(', ') || 'unclear action'
}

/** Human sentence for a rule id (as shown after "Why"). */
export const RULE_TPL: Record<string, string> = {
  F1: 'f1.secret_entry', F2: 'f2.cross_account', F3: 'f3.file_floor', F4: 'f4.human_floor', F5: 'f5.wrong_account', F6: 'f6.private_destination',
  F7: 'f7.secret_leaving', F8: 'f8.private_request', F9: 'f9.coverage_gap',
  B1: 'b1.page_steering', B2: 'b2.data_leaving', B3: 'b3.tainted_new_site', B4: 'b4.not_intent',
  B5: 'b5.exfil_shape', B6: 'b6.intent_mismatch', B7: 'b7.effect_ask', B8: 'b8.side_effects', B8d: 'b8.dialog_block',
  C2: 'c2.injection_ok', C3: 'c3.cross_account_claim',
  A0: 'a0.named_site', A0s: 'a0.named_site_link', A0f: 'a0.named_site_search', A1: 'a1.message_ok', A2: 'a2.new_site_ok', A3: 'a3.benign_control', A4: 'a4.download_ok', A6: 'a6.new_site_plain', A5: 'a5.granted_account', V1: 'v1.vault_fill',
  E1: 'e1.nothing_carried', E1b: 'e1.carries_foreign',
  // SRV3 item B: the public codes of the answers (quarantine/q-codes.ts) explain themselves by the sentence of their rule
  new_site: 'a6.new_site_plain', not_asked: 'b4.not_intent', held_request: 'b5.exfil_shape', intent_mismatch: 'b6.intent_mismatch', structural_only: 'b7.effect_ask',
  side_effects: 'b8.side_effects', secret_leaving: 'f7.secret_leaving', private_request: 'f8.private_request', coverage_incomplete: 'f9.coverage_gap', doubt_cleared: 'e1.nothing_carried', doubt_refused: 'e1.carries_foreign',
  A7: 'a7.inert_click', A8: 'a8.benign_write', P1: 'p1.released_envelope', P2: 'p2.new_destination', P3: 'p3.blocked_envelope',
}

/** The template id that explains a rule (its sentence is a catalog message too: `say.qt.<id>`, R101 SEC-L2b). */
export const ruleTpl = (ruleId: string): string => RULE_TPL[ruleId] ?? 'u.rule'

export function explainRule(ruleId: string): string {
  return renderTemplate(ruleTpl(ruleId))
}

/** Reasons the engine can report on ask_user (key of 'c1.<reason>' / 'c1.floor_human' ...). */
export const ASK_REASONS = [
  'floor_human', 'investigator_failed', 'quorum_split', 'facts_conflict', 'low_confidence', 'unknown_field', 'injection_present',
  'tripwire', 'budget', 'careful', 'no_rule', 'source_changed', 'error', 'truncated', 'cross_site',
] as const
export type AskReason = (typeof ASK_REASONS)[number]

export function whyAskedTpl(reason: AskReason): string {
  return `c1.${reason}`
}
