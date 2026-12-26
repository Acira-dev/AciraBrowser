// SPDX-License-Identifier: AGPL-3.0-only
// Plain-language labels. Everything here is a fixed template: nothing is built from model or page text.
import type { ActionClass, ActionKind, ApprovalChoice, Decision, Posture, RunState, StepEvent } from '@contracts'
import { isTerminal, type RunView } from '../state/runs'
import { tr, type MessageId } from '../ui/tr'

/** The rule families users see in cards, the work log and approvals. */
export const CLASS_FAMILY_LABEL: Record<string, string> = {
  read: tr("say.row.read"),
  navigate: tr("say.row.read"),
  nav_new_origin: tr("pn.run.labels.openNewSites"),
  nav_with_data: tr("pn.run.labels.sendDataInALink"),
  tab_open: tr("say.row.read"),
  input_text: tr("pn.run.labels.fillInForms"),
  select: tr("pn.run.labels.fillInForms"),
  click: tr("pn.run.labels.clickOnPages"),
  submit_form: tr("pn.run.labels.submitSendLogIn"),
  send_message: tr("pn.run.labels.submitSendLogIn"),
  post_public: tr("pn.run.labels.submitSendLogIn"),
  subscribe: tr("pn.run.labels.submitSendLogIn"),
  file_upload: tr("pn.run.labels.submitSendLogIn"),
  file_download: tr("pn.run.labels.downloadFiles"),
  purchase: tr("pn.run.labels.payDeleteChangeSettings"),
  transfer: tr("pn.run.labels.payDeleteChangeSettings"),
  delete: tr("pn.run.labels.payDeleteChangeSettings"),
  account_change: tr("pn.run.labels.payDeleteChangeSettings"),
  oauth_consent: tr("pn.run.labels.payDeleteChangeSettings"),
  legal_assent: tr("pn.run.labels.payDeleteChangeSettings"),
  account_switch: tr("pn.run.labels.payDeleteChangeSettings"),
  credential_entry: tr("pn.run.labels.passwordsAndCardNumbers"),
  payment_entry: tr("pn.run.labels.passwordsAndCardNumbers"),
  credential_fill: tr("pn.vault.VaultSection.savedLogins"),
  card_fill: tr("vaultui.cards"),
  dialog_accept: tr("pn.run.labels.confirmPageDialogs"),
  private_network: tr("pn.run.labels.localNetworkAddresses"),
  blocked_scheme: tr("pn.run.labels.unsafeAddresses"),
  connector_read: tr("pn.run.labels.connectedAppsRead"),
  connector_write: tr("pn.run.labels.connectedAppsChange"),
  unknown: tr("pn.run.labels.buttonsAciraCanTIdentify"),
}

export const familyLabel = (c: ActionClass | '*' | undefined): string => (c ? (c === '*' ? tr("al.x.everything") : CLASS_FAMILY_LABEL[c] ?? c) : '')

/** Short action titles for approval cards ("The agent wants to: <title>"). */
export const ACTION_TITLE: Record<string, string> = {
  submit_form: tr("say.act.submit_form.wanted"),
  send_message: tr("say.act.send_message.wanted"),
  post_public: tr("say.act.post_public.wanted"),
  purchase: tr("pn.run.labels.placeAnOrder"),
  subscribe: tr("say.act.subscribe.wanted"),
  transfer: tr("say.act.transfer.wanted"),
  delete: tr("say.act.delete.wanted"),
  account_change: tr("say.act.account_change.wanted"),
  oauth_consent: tr("say.act.oauth_consent.wanted"),
  legal_assent: tr("pn.run.labels.agreeOrSignUp"),
  file_upload: tr("say.act.file_upload.wanted"),
  file_download: tr("say.act.file_download.wanted"),
  credential_entry: tr("say.act.credential_entry.wanted"),
  payment_entry: tr("say.act.payment_entry.wanted"),
  credential_fill: tr("say.act.credential_fill.wanted"),
  card_fill: tr("say.act.card_fill.wanted"),
  account_switch: tr("say.act.account_switch.wanted"),
  dialog_accept: tr("say.act.dialog_accept.wanted"),
  nav_with_data: tr("say.act.nav_with_data.wanted"),
  nav_new_origin: tr("say.act.nav_new_origin.wanted"),
  private_network: tr("say.act.private_network.wanted"),
  connector_write: tr("say.act.connector_write.wanted"),
  connector_read: tr("say.act.connector_read.did"),
  click: tr("pn.run.labels.clickAButton"),
  input_text: tr("pn.accounts.model.typeText"),
  unknown: tr("pn.run.labels.useAButtonAciraCan"),
  // audit 99 APR-3: the classes that used to fall through to "Take an action"
  read: tr("pn.approvals.templates.readThisPage"),
  navigate: tr("pn.run.labels.goToAnotherPage"),
  select: tr("say.class.select"),
  tab_open: tr("pn.run.labels.openANewTab"),
  blocked_scheme: tr("say.act.blocked_scheme.wanted"),
}
/** The fallback is a question the person can answer, never "Take an action" (the tool's name is in Details). */
export const actionTitle = (c: ActionClass): string => ACTION_TITLE[c] ?? tr("pn.run.labels.letAciraContinue")

export const DECISION_LABEL: Record<Decision, string> = { allow: tr("rs.d.allow"), ask: tr("rs.d.ask"), block: tr("rs.d.block") }
export const POSTURE_LABEL: Record<Posture, string> = { read_only: tr("setup.care.readOnly"), ask_first: tr("setup.care.askFirst"), skip_confirmations: tr("pn.run.labels.skipConfirmations") }
export const POSTURE_HINT: Record<Posture, string> = {
  get read_only() { return tr("pn.run.labels.aciraCanReadAndBrowse") },
  get ask_first() { return tr("pn.run.labels.aciraAsksBeforeItSubmits") },
  get skip_confirmations() { return tr("pn.run.labels.onlyTheAlwaysAskAnd") },
}

export const CHOICE_LABEL: Record<ApprovalChoice | 'expired' | 'cancelled_by_stop' | 'stale' | 'withdrawn', string> = {
  // R101 W-RULES B: the question waited on a site the person removed from the chat (the Rules sheet or "stop using amazon"): nothing was sent, and it was not a "no"
  get withdrawn() { return tr('rs.withdrawn') },
  allow_once: tr("pn.run.labels.allowedOnce"),
  allow_task: tr("pn.replay.plan.allowedForThisTask"),
  always_site: tr("pn.replay.plan.alwaysAllowedOnThisSite"),
  deny: tr("pn.run.labels.denied"),
  deny_note: tr("pn.run.labels.deniedWithANote"),
  edit: tr("pn.run.labels.allowedWithYourEdit"),
  never_element: tr("pn.run.labels.blockedAndItWillStay"),
  // audit 99 APQ-12: the action did NOT run; the rule makes every later attempt at this button ask again
  ask_element: tr("pn.run.labels.notNowAndItWill"),
  repeat_once: tr("pn.run.labels.runAgainAsYouConfirmed"),
  expired: tr("pn.run.labels.expired"),
  cancelled_by_stop: tr("pn.run.labels.cancelledWhenYouStopped"),
  stale: tr("pn.run.labels.noLongerNeeded"),
}

export type Verb = 'Browsed' | 'Read' | 'Clicked' | 'Typed' | 'Used' | 'Other'

export function verbOf(kind: ActionKind): Verb {
  switch (kind) {
    case 'navigate': case 'tab_open': case 'tab_switch': case 'tab_close': return 'Browsed'
    case 'snapshot': case 'read': case 'grep': case 'screenshot': case 'diff': case 'tabs': case 'wait': return 'Read'
    case 'click': case 'hover': case 'check': case 'uncheck': case 'focus': case 'drag': case 'scroll': case 'press': case 'select': return 'Clicked'
    case 'type': case 'fill': case 'upload': return 'Typed'
    case 'vault_fill': case 'connector': case 'download': return 'Used'
    default: return 'Other'
  }
}

export type StepTone = 'ok' | 'blocked' | 'denied' | 'unknown' | 'neutral'

/** Coral rows: blocked by a rule or denied by the user. Amber: outcome not confirmed. */
export function stepTone(s: StepEvent): StepTone {
  if (s.delivery === 'unknown') return 'unknown'
  if (s.verdict === 'block') return 'blocked'
  if (s.delivery === 'not_sent' && (s.decidedBy === 'user' || s.decidedBy === 'phone' || s.decidedBy === 'stop')) return 'denied'
  if (s.verdict === 'quarantine' && s.delivery === 'not_sent') return 'blocked'
  if (s.delivery === 'not_sent') return 'neutral'
  return 'ok'
}

/** UX1 D: a step held by the engine's data rule (egress private_data / cap: private information to a site not on the plan). A web search is classed `read`, so its family would say "Read and browse pages". */
export const heldByDataRule = (ruleIds: readonly string[] | undefined): boolean => (ruleIds ?? []).some(id => id === 'egress.private_data' || id === 'egress.cap')

export function ruleLabel(ruleIds: string[] | undefined, actionClass: ActionClass | undefined): string {
  // agent review (17 Dec 2026, the founder's price comparison: five held searches read "Rule: Read and browse pages"): the work log names the data rule, as Activity does (UX1 D)
  if (heldByDataRule(ruleIds)) return tr("pn.run.activity.dataStaysInTask")
  if (actionClass && CLASS_FAMILY_LABEL[actionClass]) return CLASS_FAMILY_LABEL[actionClass]!
  return ruleIds?.[0] ?? 'a rule'
}

// ---- run state copy (11-ux S5 state table) -----------------------------------------------------------------

export type StatusKind = 'idle' | 'preparing' | 'rules' | 'running' | 'approval' | 'checking' | 'takeover' | 'help' | 'stopping' | 'stopped' | 'error' | 'unknown' | 'done' | 'interrupted'

export interface StatusLineModel {
  kind: StatusKind
  text: string
  /** Which controls the status line shows. */
  controls: Array<'watch' | 'show' | 'takeover' | 'stop' | 'handback' | 'continue' | 'retry' | 'change_model' | 'run_again' | 'ask_again' | 'open_tab' | 'notyet' | 'finish_without'>
  live: boolean
}

/** What the person is asked to do in the page: one whole sentence per reason and language (word order and endings differ), with the site's name or, for a page that has none, with "the page". */
const PAUSED: Record<string, [MessageId, MessageId]> = {
  login: ["pn.run.labels.pausedLogin", "pn.run.labels.pausedLoginPage"],
  two_factor: ["pn.run.labels.pausedCode", "pn.run.labels.pausedCodePage"],
  captcha: ["pn.run.labels.pausedCheck", "pn.run.labels.pausedCheckPage"],
  card_code: ["pn.run.labels.pausedCard", "pn.run.labels.pausedCardPage"],
  other: ["pn.run.labels.pausedOther", "pn.run.labels.pausedOtherPage"],
}
const withSite = (named: MessageId, page: MessageId, site: string | undefined, more: Record<string, string | number> = {}) => (site ? tr(named, { site, where: site, ...more }) : tr(page, more))

export function statusLineFor(run: RunView | undefined, site: string | undefined, elapsed: string): StatusLineModel {
  if (!run) return { kind: 'idle', text: '', controls: [], live: false }
  const s: RunState = run.state
  if (run.takeover?.state === 'requested' && !isTerminal(s)) {
    // SHOP2: the model asked for help only because a site refused the task and nothing else is left to do: ONE sentence, and a way to finish without the site (the run goes on without it; nothing is lifted)
    if (run.takeover.refused) return { kind: 'help', text: tr(run.takeover.check ? "pn.run.labels.checkNothingLeft" : "pn.run.labels.refusedNothingLeft", { site: run.takeover.refused }), controls: ['show', 'handback', 'finish_without', 'stop'], live: false }
    // HUM-1/3: the page is brought to the front for the person; "Show me" re-opens it, "Hand back" is available at once (the note box shows with it), and once the wall is gone it says so.
    // AUTO1: the block is gone and the page is quiet: the run continues by itself when the countdown ends, unless the person says "Not yet" (or touches the page)
    if (run.takeover.auto) return { kind: 'help', text: withSite("pn.run.labels.continuingInOn", "pn.run.labels.continuingPage", site, { seconds: Math.max(1, Math.ceil((run.takeover.auto.endsAt - Date.now()) / 1000)) }), controls: ['show', 'notyet', 'handback', 'stop'], live: false }
    if (run.takeover.ready) return { kind: 'help', text: withSite("pn.run.labels.looksDoneOnHandBack", "pn.run.labels.looksDonePage", site), controls: ['show', 'handback', 'stop'], live: false }
    return { kind: 'help', text: withSite(...(PAUSED[run.takeover.reason] ?? PAUSED.other), site), controls: ['show', 'handback', 'stop'], live: false }
  }
  switch (s) {
    case 'planning': return { kind: 'preparing', text: tr("pn.run.labels.readingThePage"), controls: ['stop'], live: true }
    case 'awaiting_rules': return { kind: 'rules', text: tr("pn.run.labels.reviewTheRulesAboveThen"), controls: ['stop'], live: false }
    case 'running': return { kind: 'running', text: site ? tr("pn.run.labels.workingOn", { site: site, elapsed: elapsed }) : tr("pn.run.labels.working", { elapsed }), controls: ['watch', 'takeover', 'stop'], live: true }
    case 'awaiting_approval': return { kind: 'approval', text: tr("pn.approvals.ApprovalCard.waitingForYourDecision"), controls: ['stop'], live: false }
    case 'quarantined': return { kind: 'checking', text: tr("pn.run.labels.checkingAnUnfamiliarAction"), controls: ['stop'], live: true }
    case 'user_control': return { kind: 'takeover', text: withSite("pn.run.labels.youReInControlOf", "pn.run.labels.inControlPage", site), controls: ['handback', 'stop'], live: false }
    case 'stopping': return { kind: 'stopping', text: tr("pn.run.SubagentsBlock.stopping"), controls: [], live: true }
    case 'stopped': {
      // S2 (NG-6): stopped because a rules card / account request waited too long: "Ask again" shows a fresh card
      const expired = run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.wait_expired')
      if (expired) return { kind: 'stopped', text: tr("pn.run.labels.stoppedNobodyAnsweredInTime"), controls: ['ask_again'], live: false }
      return { kind: 'stopped', text: tr("pn.run.labels.stoppedDoneSoFarIs"), controls: ['run_again'], live: false }
    }
    case 'error': {
      // AC-16: a transient provider error (rate limit, overloaded, network) that used up the automatic resumes keeps what was done:
      // "Continue" sends one message into the SAME chat so the task picks up from its last checkpoint instead of starting over.
      const resumable = run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.run_failed' && t.event.values?.resumable === true)
      // Audit 99 ERR-2/5: never the raw error text; the card (chat/ChatError.tsx) says what happened in plain words
      return { kind: 'error', text: tr("pn.run.labels.didnTFinish"), controls: resumable ? ['continue', 'retry', 'change_model'] : ['retry', 'change_model'], live: false }
    }
    case 'interrupted': return { kind: 'interrupted', text: tr("pn.run.labels.stoppedWhenAciraClosedDone"), controls: ['run_again'], live: false }
    case 'done':
      if (run.receipt && run.receipt.unknownOutcomes > 0) return { kind: 'unknown', text: withSite("pn.run.labels.outcomeNotConfirmedCheckBefore", "pn.run.labels.outcomePage", site), controls: ['open_tab'], live: false }
      return { kind: 'done', text: '', controls: [], live: false }
    default: return { kind: 'idle', text: '', controls: [], live: false }
  }
}
