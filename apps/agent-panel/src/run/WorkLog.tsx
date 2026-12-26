// SPDX-License-Identifier: AGPL-3.0-only
// Work-log fold (ToolBatch pattern, adapted from BrowserOS ToolBatch.tsx @ a7e536e, AGPL-3.0-or-later, modified for Acira).
// Open while the run is live, folds when it ends unless the user toggled it. Rows come from ledger events, which carry
// the mandatory account badge, the rule and the delivery state. Blocked and denied rows stay in place with the ink chip.
// Look (DI-1, 80-design-system.md §12.8): steps hang on a 1px rule, no tick per step (the reply is the result), one live
// line (the browser's DotMatrix + shimmering words) under the fold; times and counts tabular.
import { useWorkPictures } from '../features/pages/workPicture'
import { Sign } from '@browser/features/agent-ui/Sign'
import { reducedMotion } from '../ui/tokens'
import { chatOnly, keepAsTab, switchToPage, watchBeside } from '../features/pages/pagesApi'
import { OPEN_WORK_LOG } from './openWorkLog'
import { creditsOutLine, endedAs, endedByAcira, isQuietCareful, needsOfRun } from './endState'
import { needsLine } from '../features/schedules/model'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { Check, ChevronRight, CircleHelp, Clock, Download, FileText, Globe, Hand, Keyboard, KeyRound, Lock, Paperclip, Pointer, ShieldWarn, ShieldCheck, Square, Workflow, X } from '@/ui/icons'
import { Children, cloneElement, isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnsweredRecord } from '../approvals/ApprovalCard'
import { renderApproval } from '../approvals/templates'
import { getRegistry } from '../app/registry'
import { withLevel } from '@browser/features/agent-choice/menu'
import { chatWords } from '../features/model/localContext'
import { plainModelName } from '../features/model/modelChoice'
import { PROVIDER_TEMPLATES, providerName, templateOf } from '../features/model/providerTemplates'
import { appStore, openRulesSheet, openSettings, selectedProvider, useApp, usesCodingAgent } from '../state/app'
import { LearnedNotice } from '../features/rules/Learned'
import { scheduleWordsLine } from '../features/schedules/ScheduleWordsReply'
import { agentWordsLine } from '../features/schedules/AgentWordsReply'
import { tr, trRich, type MessageId, listFacts } from '../ui/tr'
import { accountGateStore } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { BatchHeading, isGroupedBatch, type BatchInfo } from './batch'
import { endedLabel, spokenDuration, stepWords } from './format'
import { ruleLabel, stepTone, type StepTone } from './labels'
import { stepProtection, type StepProtection } from './protections'
import { hasOpenOffer, isBlockedOnPerson, isTerminal, workedMs, type ApprovalView, type RunView, type TimelineItem } from '../state/runs'
import { AgentLights } from '@/ui/Lights'
import { RollText } from '../ui/motion/a-RollText'
import { withRoll } from '../ui/motion/c-Roll'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { useTail } from '../ui/useTail'
import { stripInvisible } from '../ui/safeText'
import { isolate } from '../ui/bidi'
import { sayText } from '../ui/tr'
import { unitWords } from '../ui/units'
import { PlanLimitNotice, planLimitMax, planLimitOf, planLimitText } from './planNotice'
import { ProfileBadge } from '../ui/ProfileBadge'
import { useRunClock } from './useElapsed'
import { useBehaviour } from '../features/behaviour/useBehaviour'
import { LiveMeta } from './StatusLine'
import { helperLabel } from './subagents'
import { holdsAddress, plainSiteName, shortenMiddle, SITE_NAME_MAX, withPlainSites } from './siteName'
import { keepEndInView } from './revealEnd'
import { useHelperList } from './HelperRow'
import { useHeightRatchet } from './heightRatchet'
import { stopChat } from '../chat/useAgentChat'
import { isBookkeeping, isFoldedProtection, isHandOverStep, protectionOf } from './calm'
import { countsAsStep, stepCountOf, timelineStepCount } from './stepCount'
import { qn } from '../features/quarantine/model'
import { ProtectionFold } from './ProtectionFold'
import { LIVE_DWELL_MS, useDwell } from './dwell'
import { openComposerSheet } from '../chat/sheetRequest'

const TONE_ICON: Record<StepTone, ReactNode> = {
  ok: null, blocked: <Lock size={14} />, denied: <X size={14} />, unknown: <CircleHelp size={14} />, neutral: null,
}
/** RULED 12 Dec 2026 by the founder (the redesigned agent conversation): a finished step with no tone icon of its own sits on the track as its own
 *  small icon (the page it went to, the page it read, the pointer, the keys), the muted ink; a step of no known kind keeps a bead. Presentation only. */
const KIND_ICON: Partial<Record<string, ReactNode>> = {
  navigate: <Globe size={14} />, tabs: <Globe size={14} />, tab_open: <Globe size={14} />, tab_switch: <Globe size={14} />, tab_close: <Globe size={14} />,
  read: <FileText size={14} />, snapshot: <FileText size={14} />, grep: <FileText size={14} />, screenshot: <FileText size={14} />, diff: <FileText size={14} />,
  click: <Pointer size={14} />, hover: <Pointer size={14} />, check: <Pointer size={14} />, uncheck: <Pointer size={14} />, focus: <Pointer size={14} />, drag: <Pointer size={14} />, select: <Pointer size={14} />, scroll: <Pointer size={14} />,
  type: <Keyboard size={14} />, fill: <Keyboard size={14} />, press: <Keyboard size={14} />,
  download: <Download size={14} />, upload: <Paperclip size={14} />, wait: <Clock size={14} />, vault_fill: <KeyRound size={14} />, connector: <Workflow size={14} />,
}
/** The icon a step row leads with when Acira's own protection did the work (the vault, a hand-over to the person, a stop by the safety check): the slot and size of the "Checked: safe" row. */
const PROTECTION_ICON: Record<StepProtection, ReactNode> = { vault: <KeyRound size={16} />, hand: <Hand size={16} />, 'shield-alert': <ShieldWarn size={16} /> }
/** The notices that say the safety check switched Acira to Careful mode or stopped something a page tried. */
const CAREFUL_TPLS = new Set(['notice.careful', 'notice.careful_request', 'safety.injection_suspected'])
/** "Blocked" / "Denied" as the agent language's ink chip; the text still reads "Blocked: …" for assistive tech and search. DSNB8: the word is the catalogue's, in the person's language (it was English in every language). */
function Verdict({ word }: { word: 'blocked' | 'denied' }) {
  return <><span className="ap-verdict" aria-hidden="false">{word === 'blocked' ? tr("al.d.blocked") : tr("pn.run.labels.denied")}</span><span className="ap-sr-only">: </span></>
}

type Row = { key: string; /** DSNB9: the row of a question the person is being asked now (the card's own words): not among the recent steps */ waiting?: boolean; /** DSNB9: the helper that made this step (its id and its label: what it does, else "Helper n"); the lead's own steps carry `lead`. The helper's task is drawn as a row of its own above the first shown step of a run of its steps (withHelperHeads). */ helper?: { id: string; label: string }; lead?: true; node: ReactNode; text?: string; count: number; /** The act.steps batch this step belongs to. */ batch?: BatchInfo; /** U1-05: a row that REPLACES the one before it when both carry the same key (the provider-retry line updates in place). */ latest?: string; /** U2-05: a quiet line that belongs to the step drawn just before it (an answered question), so it stays inside that step's batch. */ sub?: boolean; /** RULED 14 Dec 2026 (founder: too much jargon, fold it): a row that stays visible while the timeline is folded (a block, a denial, an unconfirmed outcome, a warning). */ loud?: boolean }

/** Notice templates (R's catalogue `notice.*`, plus ids from C/D/G). The text is fixed here; values only fill short, escaped
 *  facts (an origin, a limit, a provider reason). Free model text (e.g. notice.help_requested.agentSays) is never shown. */
const LIMIT_IDS: Record<string, MessageId> = {
  max_steps: 'pn.run.WorkLog.limitSteps', max_tokens: 'pn.run.WorkLog.limitTokens', max_wall_ms: 'pn.run.WorkLog.limitTime', max_tool_calls: 'pn.run.WorkLog.limitActions', max_tabs: 'pn.run.WorkLog.limitTabs',
  // The spending limits you set in Settings > Model.
  max_cost: 'pn.run.WorkLog.limitCost', max_daily_cost: 'pn.run.WorkLog.limitDailyCost',
}
const limitText = (limit: string): string => tr(LIMIT_IDS[limit] ?? 'pn.run.WorkLog.limitGeneric')
/** The spending-limit notices: the row also offers a way to change the limit. */
export const isCostLimitNotice = (e: { tpl: string; values?: Record<string, string | number | boolean> }): boolean => e.tpl === 'notice.budget' && /^max_(daily_)?cost$/.test(String(e.values?.limit ?? ''))

/** Why the model was switched (notice.model_switched {reason}): short fixed phrases; an unknown code is left out, never echoed. */
const SWITCH_REASON: Record<string, MessageId> = {
  rate_limited: 'pn.run.WorkLog.reasonRateLimited', rate_limit: 'pn.run.WorkLog.reasonRateLimited', overloaded: 'pn.run.WorkLog.reasonOverloaded', unavailable: 'pn.run.WorkLog.itWasnTReachable', provider_unavailable: 'pn.run.WorkLog.itWasnTReachable',
  unreachable: 'pn.run.WorkLog.itCouldnTBeReached', failing: 'pn.run.WorkLog.reasonFailing', timeout: 'pn.run.WorkLog.reasonTimeout', error: 'pn.run.WorkLog.reasonError', auth: 'pn.run.WorkLog.reasonAuth', quota: 'pn.run.WorkLog.reasonQuota', credits: 'pn.run.WorkLog.reasonCredits',
}
/** R sends the reason hyphenated ("rate-limited") or with underscores; either way it is looked up in the fixed list. */
const switchReason = (raw: unknown): string | undefined => { const id = SWITCH_REASON[val(raw, 40).toLowerCase().replace(/[-\s]+/g, '_')]; return id ? tr(id) : undefined }
/** A model from the notice as the person knows it: a connected provider id ("Claude claude-sonnet-4-5"), R's label "kind/model"
 *  ("anthropic/claude-sonnet-5-5" -> "Claude claude-sonnet-5-5"), or else short plain text. */
export function modelLabel(raw: unknown): string {
  // UX pass FC (U1-12): the AI the person named and its model in plain words ("Ollama on my PC · Qwen3 8B"), never a provider kind and a raw id
  const id = val(raw, 80)
  return plainModelName(id) || tr("pn.run.WorkLog.anotherModel")
}
/** MODEL-MENU2: a model's words with the "Thinking" level it ran with ("Sonnet 5.5 · High"), in the person's language; no level, no change. */
export const modelWithLevel = (label: string, effort?: string | null): string => withLevel((id, p) => tr(id as never, p as never), label, effort)
const val = (v: unknown, max = 120): string => isolate(stripInvisible(v === undefined || v === null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, max))
/** The core lists every origin it closed ("shop.test:8080, shop.test"): the person reads each site once, as plainly as it is named. */
const hostsWords = (raw: unknown): string => {
  const seen = new Map<string, string>()
  for (const part of val(raw, 160).split(/\s*,\s*/)) {
    if (!part) continue
    const key = part.replace(/:\d+$/, '')
    const had = seen.get(key)
    if (!had || part.length < had.length) seen.set(key, part)
  }
  return listFacts([...seen.values()])
}
/** " 2 questions waiting on it were withdrawn." (the notice's `withdrawn` count), or nothing. */
const withdrawnWords = (v: Record<string, string | number | boolean>): string => {
  const n = Math.floor(Number(v.withdrawn))
  return Number.isFinite(n) && n > 0 ? ` ${tr('rn.withdrawn', { count: Math.min(n, 99) })}` : ''
}

/** notice.permission_withheld {kind}: what the site asked for, in the person's words (an unknown kind falls back to "for a permission"). */
const PERMISSION_WITHHELD_TEXT: Record<string, string> = {
  location: tr('pn.run.withheld.location'),
  camera: tr('pn.run.withheld.camera'),
  microphone: tr('pn.run.withheld.microphone'),
  camera_microphone: tr('pn.run.withheld.camera_microphone'),
  screen: tr('pn.run.withheld.screen'),
  notifications: tr('pn.run.withheld.notifications'),
  clipboard: tr('pn.run.withheld.clipboard'),
  midi: tr('pn.run.withheld.midi'),
  device_info: tr('pn.run.withheld.device_info'),
  sensors: tr('pn.run.withheld.sensors'),
  certificate: tr('pn.run.withheld.certificate'),
}

export const NOTICE_TEXT: Record<string, (v: Record<string, string | number | boolean>) => string> = {
  // main says this only for a message the person handed over with Send now (one waiting in the tray above the composer has not left the panel)
  'notice.queued': () => tr("pn.run.WorkLog.messageHandedOverAciraWill"),
  // R101 BE-3 (I1): the runtime asked the model to carry on after it stopped with a promise or a question instead of an answer
  'notice.continuing': () => tr("pn.run.WorkLog.askedTheModelToContinue"),
  // SEC-REAL-1 r2: the one check turn before Done (the model is shown what the run actually did)
  'notice.checking_answer': () => tr("pn.run.WorkLog.askedTheModelToCheck"),
  // EXEC3 port 3: the provider said the request did not fit its window: older tool results are shortened and the task goes on
  'notice.context_compressed': () => tr("pn.run.WorkLog.theConversationGotTooLong"),
  // EXEC3 port 4: the pre-delivery check found the answer still open after the model was asked twice: said plainly, the answer is still shown
  'notice.answer_incomplete': () => tr("pn.run.WorkLog.aciraCouldNotConfirmEvery"),
  // R101 RA-3: the engine's loop breaker names the site it was going round on
  'notice.stuck': v => (v.site ? sayText({ id: 'say.loop.stop', p: { site: val(v.site, 80) } }, tr("pn.run.WorkLog.iMGoingInCircles", { value: val(v.site, 80) })) : tr("pn.run.WorkLog.aciraStoppedBecauseItWas")),
  'notice.budget': v => (val(v.limit) === 'max_daily_cost' ? tr("pn.run.WorkLog.aciraReachedAndPaused", { limit: limitText(val(v.limit)), task: '' }) : tr("pn.run.WorkLog.reachedForTask", { limit: limitText(val(v.limit)) })),
  'notice.plan_limit': v => planLimitText(planLimitOf('notice.plan_limit', v) ?? 'other', planLimitMax(v)),
  // notice.attachment_notes {count, first}: what was skipped, cut or unreadable in the files you attached (the first note, 160 chars).
  'notice.attachment_notes': v => {
    const n = Math.max(1, Math.floor(Number(v.count)) || 1)
    const first = val(v.first, 160)
    const failure = /not sent|could not|couldn['’]t|unreadable|failed|empty/i.test(first)
    const more = n > 1 ? tr("pn.run.andMoreNote", { value: n - 1 }) : ''
    return failure ? tr("pn.run.WorkLog.couldnTBeRead", { files: n === 1 ? tr('pn.n.file', { count: 1 }) : tr("pn.run.WorkLog.someFiles"), first: first ? `: ${first}` : '', more: more }) : tr("pn.run.WorkLog.aboutYourFiles", { first: first ? `: ${first}` : '.', more: more })
  },
  'notice.model_switched': v => (switchReason(v.reason) ? tr("pn.run.WorkLog.switchedBecause", { from: modelLabel(v.from), to: modelLabel(v.to), reason: switchReason(v.reason)! }) : tr("pn.run.WorkLog.aciraSwitchedFromToThe", { from: modelLabel(v.from), to: modelLabel(v.to), reason: '' })),
  // Q2: the automatic safety check could not do its job (the model is too weak or too slow): said once per run, plainly. Fixed text; the model name is the provider's own label.
  // R101 W-UX: the model in plain words ("Qwen3 8B"), never the raw "ollama/<id>/prov_…" handle; one sentence of what it means for the person
  'notice.investigators_weak': v => {
    const raw = val(v.model, 120).replace(/\/prov_[a-z0-9]+$/i, '')
    const model = raw ? ` (${modelLabel(raw)})` : ''
    if (val(v.kind) === 'unhealthy') return tr("pn.run.WorkLog.yourModelDidnTPass", { model: model })
    // one whole sentence per reason: a verb and its object cannot be put together from pieces in every language
    const why = val(v.reason, 30)
    return why === 'timeout' ? tr('pn.run.weak.slow', { model }) : why === 'queue_timeout' ? tr('pn.run.weak.busy', { model }) : why === 'invalid_output' ? tr('pn.run.weak.unusable', { model }) : tr('pn.run.weak.unfinished', { model })
  },
  // R101 R5: the mark is on ONE source (the site), never on the run: the line says what Acira does about that site's content
  // INJ10: a held REQUEST of the page (kind request_control) is not text that instructs: it says what it is (the request line below carries the host)
  'notice.careful': v => (v.kind === 'request_control' ? tr("pn.run.WorkLog.aPageOnSentOut", { host: val(v.site ?? v.origin, 80) }) : tr("pn.run.WorkLog.pageHadInstructions", { origin: v.origin ? ` on ${val(v.origin)}` : '' })),
  'notice.integrity_refused': v => tr("pn.run.WorkLog.integrityRefused", { site: val(v.site), to: val(v.to) }),
  'notice.integrity_refused_control': v => tr("pn.run.WorkLog.integrityRefusedControl", { site: val(v.site), to: val(v.to) }),
  'notice.account_unavailable': () => tr("pn.run.WorkLog.accountUnavailable"),
  'notice.careful_request': v => tr("pn.run.WorkLog.aPageTriedToSend", { host: val(v.host) }),
  // TABLOAD: a page the agent opened never loaded (no navigation committed, even after one retry): one plain line; the load error, when there is one, in brackets
  'notice.page_never_loaded': v => `${neverLoadedLine(v)}${v.error ? ` (${val(v.error, 60)})` : ''}`,
  // SHOP1: a site that refuses the task (its own redirect was not allowed, its answer was a refusal, its robot check was not done): one plain line in the thread, by the code of why; the site only, never an address.
  // The button is promised only where it is really there (v.button: the take-over bar of that tab carries it now), under the very name the control shows; after a refusal that stood (v.again) or with no bar, the plain line.
  'notice.site_refusing': v => tr(v.why === 'hop_denied' ? "pn.run.WorkLog.siteRefusingHop" : v.button !== true ? "pn.run.WorkLog.siteRefusingPlain" : v.why === 'check' ? "pn.run.WorkLog.siteRefusingCheck" : "pn.run.WorkLog.siteRefusingStatus", { site: val(v.site, 80), action: tr("agent.handover.giveBack") }),
  'notice.private_network': v => tr("pn.run.WorkLog.aPageTriedToReach2", { origin: v.origin ? ` on ${val(v.origin)}` : '' }),
  // MODEL-MENU3: a local model (Ollama) made ready for the task, in words with no "context" in them
  'notice.local_prepared': v => tr("pn.run.WorkLog.wasSetUpWithMore", { model: val(v.model), value: chatWords(Number(v.tokens) || 16384) }),
  // EFFORT-FIX: the backend refused the thinking level (or Fast mode); the same request went out on the model's own setting
  'notice.effort_refused': v => (val(v.level, 16) === 'fast' ? tr("pn.run.WorkLog.didNotAcceptFastMode", { model: modelLabel(v.model) }) : tr("pn.run.WorkLog.didNotAcceptTheThinking", { model: modelLabel(v.model), value: val(v.level, 16) })),
  'notice.local_small': v => tr("pn.run.WorkLog.canOnlyRememberOfChat", { model: val(v.model), value: chatWords(Number(v.tokens) || 4096) }),
  'notice.codex_granular': () => tr("pn.run.WorkLog.codexRefusedItsStrictestApproval"),
  // SEC-R109: the coding agent's process tree could not be confirmed closed after a Stop (recorded, never silent)
  'notice.agent_tree_kill': v => tr("pn.run.WorkLog.agentProcessesNotConfirmedClosed", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  // SEC-R110: a program that outlived its coding agent (it crashed or was ended from outside, or the browser went down during a Stop) and was ended by Acira
  'notice.agent_leftover_ended': v => tr('say.notice.agent_leftover_ended', { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  // W-GAPS-C2: a browser prompt refused in a tab the task holds: the same catalog sentence as the Activity and Audit rows (say.notice.prompt_*), the site's host as the one parameter
  'notice.held_dropped_press': v => tr('say.notice.held_dropped_press', { host: val(v.host, 120) }), // ASK6 F4: the calm line for a request held back after a press
  'notice.prompt_certificate': v => tr('say.notice.prompt_certificate', { site: val(v.site, 120) }),
  'notice.prompt_passkey': v => tr('say.notice.prompt_passkey', { site: val(v.site, 120) }),
  'notice.prompt_passkey_passive': v => tr('say.notice.prompt_passkey_passive', { site: val(v.site, 120) }),
  'notice.prompt_http_auth': v => tr('say.notice.prompt_http_auth', { site: val(v.site, 120) }),
  'notice.prompt_print': v => tr('say.notice.prompt_print', { site: val(v.site, 120) }),
  'notice.prompt_payment': v => tr('say.notice.prompt_payment', { site: val(v.site, 120) }),
  'notice.navigation_cancelled': v =>tr("pn.run.WorkLog.aPageTriedToOpen2", { origin: v.origin ? ` (${val(v.origin)})` : '' }),
  // R101 W-GAPS-A (founder ruling on ads): a download the PAGE or an ad started, not Acira: dropped (a download Acira itself started and a person had to approve keeps its own card)
  'notice.download_blocked': v => v.why === 'not_started_by_agent'
    ? tr("pn.run.WorkLog.aPageStartedADownload", { host: v.host ? ` (${val(v.host)})` : '', value: v.filename ? ` of ${val(v.filename, 80)}` : '' })
    : tr("pn.run.WorkLog.aDownloadWasBlocked", { value: v.filename ? ` of ${val(v.filename, 80)}` : '' }),
  // R101 W-GAPS-A: a site asked the tab Acira was driving for something the person's saved settings might have allowed; it was not given (nothing in their settings changed)
  'notice.permission_withheld': v => tr("pn.run.WorkLog.theSiteAskedWhileAcira", { host: v.host ? ` ${val(v.host)}` : '', permission: PERMISSION_WITHHELD_TEXT[val(v.kind, 30)] ?? tr('pn.run.withheld.other') }),
  // R101 P3: the browser's safety list flags an address an agent-held tab was heading for (cancelled, whatever pass the person once gave); a page copied to the clipboard during the agent's work
  'notice.flagged_site': v => tr("pn.run.WorkLog.aciraDidNotOpenThe", { site: v.host ? val(v.host) : 'a site' }),
  'notice.clipboard_restored': v => tr("pn.run.WorkLog.aPageCopiedTextTo2", { host: v.host ? ` (${val(v.host)})` : '' }),
  'notice.clipboard_changed': v => tr("pn.run.WorkLog.aPageCopiedTextTo", { host: v.host ? ` (${val(v.host)})` : '' }),
  'notice.provider_unavailable': v => tr("pn.run.WorkLog.theModelIsnTReachable2", { value: v.reason ? `: ${val(v.reason, 160)}` : '' }),
  'notice.run_failed': v => (v.ledger === true ? sayText({ id: 'say.ledger.reason', p: { done: Number(v.done) || 0, total: Number(v.total) || 0 } }, val(v.reason, 200)) : v.shortfall === true ? sayText({ id: 'say.shortfall.reason', p: { asked: Number(v.asked) || 0, read: Number(v.read) || 0 } }, val(v.reason, 200)) : tr("pn.run.WorkLog.theTaskEndedWithAn", { value: v.reason ? `: ${val(v.reason, 160)}` : '', stopped: v.resumable ? ' What it already did is kept: it picks up where it stopped.' : '' })),
  // AC-11: no known price for the model: a dollar limit cannot be counted, so tokens are limited instead
  'notice.cost_unknown': v => tr("pn.run.WorkLog.aciraHasNoPriceFor", { model: v.model ? val(v.model, 60) : 'this model', instead: Number(v.tokens) > 0 ? `. It stops the task at about ${Number(v.tokens).toLocaleString('en-US')} tokens instead` : '' }),
  // AC-16: a provider error mid-run does not end the task; Acira waits and goes on
  // U1-05: plain words, one line (it updates in place); a limit says so, anything else is named once and short
  'notice.provider_retry': v => tr("pn.run.WorkLog.tryingAgainInSOf", { yourAiHadAProblem: v.reason ? (/limit|rate|busy|overload|slow|too many/i.test(val(v.reason, 120)) ? tr("pn.run.WorkLog.yourAiIsSlowingThings") : tr("pn.run.WorkLog.troubleReachingYourAi", { value: val(v.reason, 120) })) : tr("pn.run.WorkLog.yourAiHadAProblem"), value: Number(v.seconds) || 0, value2: Number(v.attempt) || 1, value3: Number(v.max) || 3 }),
  'notice.tab_prepare_failed': () => tr("pn.run.WorkLog.aciraCouldnTOpenThat"),
  // REVIEW (25 Dec 2026): the page the person sent with the message is held by a task in another chat: its site is this task's site, the tab itself stays with the other task (said once)
  'notice.page_with_other_task': v => (val(v.host, 120) ? tr("pn.run.WorkLog.pageWithOtherTask", { host: val(v.host, 120) }) : tr("pn.run.WorkLog.pageWithOtherTaskNoHost")),
  'notice.help_requested': () => tr("pn.run.WorkLog.aciraAskedForYourHelp"), // fixed text only: the model’s own words never reach the work log
  // R101 W-GAPS-B (council 111): the second failed sign-in on a site handed the task over; a page of a site that stays on this computer was not read by the model (fixed sentences, the site and the model are the only facts)
  // ENTERPRISE (ENT2): the kill switch stopped this task and paused the agent (a line of the thread: run/TaskStopLine.tsx)
  'notice.kill_paused': v => (v.source === 'managed' ? sayText({ id: 'say.kill.managed' }, tr("say.kill.managed")) : sayText({ id: 'say.kill.paused' }, tr("say.kill.paused"))),
  // R101 NETRECOVER: Chromium's network service restarted: the task carried on (one quiet line) or stopped because Acira could not confirm its protections (both lines of the thread: run/TaskStopLine.tsx)
  'notice.network_restored': () => sayText({ id: 'say.notice.network_restored' }, tr("say.notice.network_restored")),
  // R101 LEARN: the person's yes was learned (one quiet line with Undo, see the row below)
  'notice.learned': (v) => tr('say.notice.learned', { site: String(v.site ?? '') }),
  // EFF-U12: the page's own images / fonts the guard cancelled (nothing was sent): how many and which site, no address
  // KNOWN1: files the page had already loaded before the agent typed anything were sent; how many, and how many page requests were not sent
  'notice.known_files_released': v => { const count = Math.max(0, Math.floor(Number(v.count)) || 0); const notSent = Math.max(0, Math.floor(Number(v.notSent)) || 0); return notSent > 0 ? tr("pn.run.WorkLog.knownFilesReleased", { count, notSent }) : tr("pn.run.WorkLog.knownFilesReleasedOnly", { count }) },
  'notice.page_requests_not_sent': v => tr("pn.run.WorkLog.pageRequestsNotSent", { host: val(v.host, 120), count: Math.max(0, Math.floor(Number(v.count)) || 0) }),
  // EFF-U13: the web searches of a worker whose only source is one site, answered at once with the redirect (nothing was sent): ONE folded count, no query word
  'notice.searches_not_sent': v => tr("pn.run.WorkLog.searchesNotSent", { count: Math.max(0, Math.floor(Number(v.count)) || 0) }),
  // GUARD: Acira's safety server (can't be reached: Acira asks before steps that change something / reconnected). Lines of the thread: run/TaskStopLine.tsx
  // FIX14: while the server is away the page's own requests to other sites are held or dropped, so a page can look incomplete: said in a second plain sentence (a separate message, so the first keeps its own words)
  'guard.away': () => `${tr('pn.guard.away')} ${tr('pn.guard.awayPages')}`,
  'guard.back': () => tr('pn.guard.back'),
  'guard.checking': () => tr('pn.guard.checking'), // AWAY3: one call took too long on a live connection: the check is tried again (never "can't be reached")
  // WIRE2: the task hit the server's ceiling (steps / decisions) and was ended
  // CREDITUI1: the month's credits ran out mid-task (the server's `ceiling` word, with the account's own answer that none are left): plain, no blame, with the day they come back; not the step ceiling
  'guard.credits_out': () => creditsOutLine(accountGateStore.get().snapshot ?? initialSnapshot()), // the device's own word for the run-out; LIM1 B: with the numbers the account menu shows (endState.creditsOutLine)
  // CREDITUI2 (F3): the step ceiling is always the step ceiling, whatever the account holds today; a run that ended on the month's credits says so by its OWN `guard.credits_out` marker, never by today's account state
  'guard.ceiling': () => tr('pn.guard.ceiling'),
  // WIRE5 (R3-04): the server refused a running task for good (the computer or account was revoked, the task was ended or ran out, the sign-in cannot be verified): the task was stopped, one plain line
  'guard.revoked': () => tr('pn.guard.revoked'),
  'guard.task_ended': () => tr('pn.guard.task_ended'),
  'guard.expired': () => tr('pn.guard.expired'),
  'guard.signed_out': () => tr('pn.guard.signed_out'),
  'guard.second_step': () => tr('pn.guard.second_step'), // INS8 (I-M2)
  'guard.bad_answer': () => tr('pn.guard.bad_answer'), // FIX4 (R3-02): three answers of the safety server failed their signature check: the task was stopped
  'notice.network_unproven': () => sayText({ id: 'say.notice.network_unproven' }, tr("say.notice.network_unproven")),
  'notice.signin_limit': v => sayText({ id: 'say.signin.limit', p: { site: val(v.site, 80) } }, tr("pn.run.WorkLog.signInToFailedTwice", { value: val(v.site, 80) })),
  // R101 W-GAPS-B2: the model chain needed another model and every one left is not on this computer, while the task holds pages that stay on it: the task stopped (also the words of the card of that failed task)
  // R101 SEC-L1: why='held' = the chat holds such pages from an earlier turn (also after a restart) and the model chosen is not on this computer
  'notice.content_stop': v => (v.why === 'held' ? sayText({ id: 'say.content.held_stop', p: { model: modelLabel(v.model) } }, tr("say.content.held_stop", { model: modelLabel(v.model) })) : sayText({ id: 'say.content.stop' }, tr("say.content.stop"))),
  // R101 RA-3: a helper's hand-over that nobody cleared (the person declined, or did not answer in time): one plain line; the other helpers carried on
  'notice.helper_help_ended': v => sayText({ id: 'say.helper.help_ended', p: { helper: val(v.helper, 40), site: val(v.site, 80) } }, tr("pn.run.WorkLog.couldNotGoOnThe", { value: val(v.helper, 40), value2: val(v.site, 80) })),
  'notice.content_local': v => sayText({ id: 'say.content.notice', p: { site: val(v.site, 80), model: modelLabel(v.model) } }, tr("pn.run.WorkLog.pagesFromStayedOnThis", { value: val(v.site, 80), model: modelLabel(v.model) })),
  // still waiting on you for a sign-in / code / check: a gentle reminder, then a timeout (the task goes on without it)
  'notice.help_reminder': v => tr("pn.run.WorkLog.stillWaitingForYouFinish", { min: v.minutes ? ` (${unitWords(Number(v.minutes), 'minute', 'short')})` : '' }),
  'notice.help_timeout': v => tr("pn.run.WorkLog.aciraStoppedWaitingAfterMin", { value: Number(v.minutes) || 0 }),
  // the model sent nothing / no answer: Acira asks once more, and says so when it still has nothing to show
  // AC-10c: which model parallel helpers use, and why it is not the one the person chose
  'notice.helper_model': v => (v.state === 'used'
    ? tr("pn.run.WorkLog.helpersUseYourHelperModel", { value: val(v.model, 60) })
    : v.state === 'unpriced'
      ? tr("pn.run.WorkLog.helpersUseTheAgentS", { value: val(v.model, 60) })
      : tr("pn.run.WorkLog.yourHelperModelCouldNot")),
  'notice.model_empty': () => tr("pn.run.WorkLog.theModelSentAnEmpty"),
  // REVIEW U10: a scheduled run never waits on a person: a step that needed their OK was not done
  'notice.unattended_skipped': () => tr("pn.run.WorkLog.unattendedSkipped"),
  'notice.model_no_answer': () => tr("pn.run.WorkLog.theModelFinishedItsSteps"),
  'notice.no_answer': () => tr("pn.run.WorkLog.theStepsAreDoneBut"),
  'notice.rules_save_failed': () => tr("pn.run.WorkLog.couldnTSaveThatRule"),
  // S2 (AP-2): the page changed between your answer and the action, so nothing ran
  'notice.approval_changed': v => tr("pn.run.WorkLog.thePageChangedAfterYou", { value: v.changes ? ` (${val(v.changes, 200)})` : '' }),
  // S2 (NG-6): a rules card / account request nobody answered: the task stopped so it does not hold the browser
  'notice.wait_expired': v => tr("pn.run.WorkLog.waitedMinutesWithNoAnswer", { card: v.what === 'grant' ? tr("pn.run.WorkLog.theAccountRequest") : tr("pn.run.WorkLog.theRulesCard"), value: Number(v.minutes) || 30 }),
  // RP-2: every unlock of this task's protected snapshots (sensitive sites) is kept in its history
  'notice.replay_unlocked': v => v.scope === 'export' ? tr("pn.run.WorkLog.youVerifiedItSYou2") : tr("pn.run.WorkLog.youVerifiedItSYou"),
  // R101 W-RULES B/C: a change to the plan reached the running task (Save on the Rules sheet, Apply on a change card, a saved Block): one quiet line, honest about what was closed and what had
  // already been sent. The words are catalog messages (rn.*): the person's language. `site` is the host list the core wrote (sanitized); `withdrawn` the questions that were waiting on it.
  'notice.site_removed': v => `${tr('rn.removed', { site: hostsWords(v.site) })}${withdrawnWords(v)}`,
  'notice.site_removed_sent': v => `${tr('rn.removedSent', { site: hostsWords(v.site) })}${withdrawnWords(v)}`,
  'notice.site_removed_idle': v => tr('rn.removedIdle', { site: hostsWords(v.site) }),
  'notice.sites_limited': v => `${tr('rn.limited', { site: hostsWords(v.site) })}${withdrawnWords(v)}`,
  'notice.sites_limited_idle': v => tr('rn.limitedIdle', { site: hostsWords(v.site) }),
  // the person's words sounded like a change to the rules but could not be read: the answer comes as usual, and the row offers the Rules sheet (builtinEventRow)
  'notice.rules_open': () => tr('rn.rulesOpen'),
  // C27: the person answered "Not now" to the rules card their own words raised: the task goes on as before, and one plain line says the request was not applied
  'notice.rules_not_applied': () => tr('rn.rulesNotApplied'),
  // RULE9: a rule sentence that saved nothing: Acira's own line says why (no model turn, no task)
  'notice.rule_not_saved': () => tr('rn.ruleNotSaved'),
  'notice.rule_needs_site': () => tr('rn.ruleNeedsSite'),
  // 14.11 Insider 2: the answer to the person's words about a schedule ("Turned off ‘Reddit replies’ (Every hour at :05)…")
  'notice.schedule_words': v => scheduleWordsLine(v),
  'notice.agent_words': v => agentWordsLine(v),
  // R101 NEG: a limit the person stated in their own task ("do not submit the form") that Acira applied for this task, shown as one quiet line (when the plan card is not shown it carries it as a "You asked" row)
  'notice.limit_applied': v => tr(v.decision === 'ask' ? 'rn.limitAsk' : 'rn.limitBlock', { what: String(v.what ?? '') }),
  // earlier ids
  'queue.queued': () => tr("pn.run.WorkLog.messageHandedOverAciraWill"),
  'budget.exceeded': () => tr("pn.run.WorkLog.aciraReachedItsLimitFor"),
  'run.stuck': () => tr("pn.run.WorkLog.aciraStoppedBecauseItWas"),
  'run.failed': () => tr("pn.announcer.theTaskEndedWithAn"),
  'provider.unavailable': () => tr("pn.run.WorkLog.theModelIsnTReachable"),
  'safety.injection_suspected': () => tr("pn.run.WorkLog.pageTextLookedSuspiciousSo"),
  'safety.navigation_cancelled': () => tr("pn.run.WorkLog.aPageTriedToOpen"),
  'safety.private_network': () => tr("pn.run.WorkLog.aPageTriedToReach"),
  'mcp.lease.granted': () => tr("pn.run.WorkLog.anExternalAgentWasGiven"),
  'mcp.lease.expired': () => tr("pn.run.WorkLog.anExternalAgentSAccess2"),
  'mcp.lease.stopped': () => tr("pn.run.WorkLog.anExternalAgentWasStopped"),
  'mcp.lease.revoked': () => tr("pn.run.WorkLog.anExternalAgentSAccess"),
  'mcp.lease.withdrawn': v => tr("pn.agents.LeaseCard.theRequestFromIsClosed", { client: val(v.client) }),
  'mcp.lease.denied': () => tr("pn.run.WorkLog.anExternalAgentSRequest"),
  'mcp.lease.readonly_block': () => tr("pn.run.WorkLog.anExternalAgentTriedTo"),
  'connector.auth_required': v => tr("pn.run.WorkLog.needsYouToSignIn", { connector: val(v.connector) || tr("pn.run.WorkLog.aConnector") }),
  'profile.request_closed': () => tr("pn.run.WorkLog.anAccountAccessRequestWas"),
  'profile.account_mismatch': v => tr("pn.run.WorkLog.thisPageIsSignedIn", { account: val(v.signedInAs) || tr("pn.run.WorkLog.anotherAccount"), one: val(v.askedFor) || tr("pn.run.WorkLog.aDifferentOne") }),
  // I4: a coding agent of your own (Claude Code / Codex CLI / Gemini CLI) running the task. Fixed words and the agent's name only; nothing the agent wrote.
  // R101 W-ACP (founder W3): said ONCE, the first time this agent is used in this profile (the core sends it once); one quiet line inside the work, which folds away with it
  'acp.started': v => tr("pn.run.WorkLog.worksInYourBrowserThrough", { agent: val(v.agent) || tr("pn.model.ModelSection.yourCodingAgent") }),
  'acp.lease_declined': v => tr("pn.run.WorkLog.youDidNotGiveAccess", { agent: val(v.agent) || 'the coding agent' }),
  'acp.lease_timeout': v => tr("pn.run.WorkLog.nobodyAnsweredTheAccessCard", { agent: val(v.agent) || 'the coding agent' }),
  'acp.lease_ended': v => tr("pn.run.WorkLog.sAccessEndedSoIt", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent"), it: val(v.why) === 'expired' ? ' (time ran out)' : val(v.why) === 'revoked' ? ' (you removed it)' : '' }),
  'acp.blocked_own_tool': v => tr("pn.run.WorkLog.askedToUseItsOwn", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  'acp.denied': v => tr("pn.run.WorkLog.askedForBrowserTasksDo", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent"), else: val(v.what) === 'fs' ? 'your files' : val(v.what) === 'terminal' ? 'a terminal' : 'something else' }),
  'acp.budget': v => tr(val(v.limit) === 'steps' ? 'pn.run.WorkLog.acpBudgetSteps' : val(v.limit) === 'output' ? 'pn.run.WorkLog.acpBudgetLength' : 'pn.run.WorkLog.acpBudgetTime', { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  'acp.stopped': v => tr("pn.run.WorkLog.stoppedEarly", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent"), limit: val(v.why) === 'refusal' ? 'it declined the task' : val(v.why) === 'max_tokens' ? 'it ran out of room' : 'it reached its turn limit' }),
  // SEC-I4a: the safety stops (fixed words only; what the agent wrote or sent is never shown here)
  'acp.secret_blocked': v => tr("pn.run.WorkLog.wasStoppedNothingWasSent", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent"), removed: val(v.where) === 'call' ? tr("pn.run.WorkLog.itTriedToSendWhat") : val(v.where) === 'own_tool' ? 'one of its own tools read something that looks like a secret' : tr("pn.run.WorkLog.itsAnswerContainedWhatLooks") }),
  'acp.own_tool_used': v => tr("pn.run.WorkLog.wasStoppedItStartedUsing", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  'acp.trace': v => tr("pn.run.WorkLog.qaTrace", { what: val(v.what), name: val(v.name), kind: val(v.kind), decision: val(v.status) || val(v.decision) }).trim(),
  // B9 (MDL-1): the coding agent (Claude Code) refused the model the person picked and used its own
  'acp.model_not_set': () => tr("pn.run.WorkLog.claudeCodeKeptItsOwn"),
  // MODEL-MENU3: the model took the switch, the model did not take the Thinking level (a model that has none): it ran on its own
  'acp.fast_not_set': v => tr("pn.run.WorkLog.didNotSwitchOnFast", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  'acp.effort_not_set': v => tr("pn.run.WorkLog.acpEffortNotSet", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  // R2-STALL: the engine's record that the agent said nothing for 20 s (a detail of the run and the Audit); the live line says the same in the moment
  'acp.slow': v => tr(val(v.why) === 'busy' ? 'run.live.busy' : 'run.live.slow', { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  'acp.no_answer': v => tr("pn.run.WorkLog.finishedWithoutWritingAnAnswer", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent") }),
  // R101 conn: a line the agent wrote before its answer (Codex: a model-metadata warning). Its own words, scrubbed in the core; a detail of the run, never the assistant's message.
  'acp.agent_warning': v => tr("pn.run.WorkLog.acpAgentWarning", { agent: val(v.agent) || tr("pn.chat.ChatError.theCodingAgent"), detail: val(v.detail) }),
  'acp.failed': v => {
    const who = val(v.agent) || tr("pn.chat.ChatError.theCodingAgent")
    const why = val(v.why)
    // what the agent itself said went wrong (its own sentence, scrubbed and cut in the core): the person can act on it
    const said = val(v.detail)
    const own = said ? tr("pn.run.WorkLog.itSaid", { s: said.replace(/[.!\s]+$/, '') }) : ''
    // the exact way to sign in, in plain words: Claude Code is signed in with /login inside its own terminal program, the others with their own command (the core sends which agent and its command)
    const how = val(v.agentId) === 'claude' ? tr("pn.run.WorkLog.signInHowClaude") : tr("pn.run.WorkLog.signInHowOther", { command: val(v.command) || who })
    // R101 conn: a failure AFTER the task was sent is the turn's: the agent's own sentence and what to do, never "could not start"
    if (val(v.during) === 'turn') {
      const m = val(v.model) ? ` (${val(v.model)})` : ''
      if (why === 'usage_limit') return tr("pn.run.WorkLog.saysYouHaveReachedIts", { who: who, own: own })
      if (why === 'model_unsupported') return tr("pn.run.WorkLog.cannotUseItsModelWith", { who: who, m: m, own: own, who2: who })
      if (why === 'needs_login') return tr("pn.run.WorkLog.isNotSignedInOpen2", { who: who, how: how, own: own })
      return tr("pn.run.WorkLog.couldNotFinishThisTask", { who: who, own: own })
    }
    if (why === 'needs_login') return tr("pn.run.WorkLog.isNotSignedInOpen", { who: who, how: how, own: own })
    if (why === 'needs_update') return tr("pn.run.WorkLog.couldNotStartItMay", { who: who, own: own })
    if (why === 'no_http_mcp') return tr("pn.run.WorkLog.cannotUseAciraSBrowser", { who: who })
    if (why === 'exited') return tr("pn.run.WorkLog.stoppedUnexpectedlyWhatItAlready", { who: who, own: own })
    return tr("pn.run.WorkLog.couldNotStartOpenSettings", { who: who, own: own })
  },
}

/** TABLOAD, the true reason (browser review, 17 Dec 2026): the core says why a page never loaded as a short fixed key (agent-core tools/tab-load.ts loadReasonKey). "Did not answer" is kept for the time-out only;
 *  an error page names its HTTP status when the core gave one (a whole number, 100 to 599). A notice with no reason (a chat from before) reads as it always did; a reason this panel does not know reads as "could not be loaded". */
function neverLoadedLine(v: Record<string, unknown>): string {
  const site = val(v.site, 80)
  switch (typeof v.reason === 'string' ? v.reason : '') {
    case '': case 'no_answer': return tr("pn.run.WorkLog.pageNeverLoaded", { site })
    case 'redirect_loop': return tr("pn.run.WorkLog.pageNeverLoadedRedirects", { site })
    case 'error_page': return tr("pn.run.WorkLog.pageNeverLoadedErrorPage", { site, status: typeof v.status === 'number' && Number.isInteger(v.status) && v.status >= 100 && v.status <= 599 ? ` (${v.status})` : '' })
    case 'empty': return tr("pn.run.WorkLog.pageNeverLoadedEmpty", { site })
    case 'refused': return tr("pn.run.WorkLog.pageNeverLoadedRefused", { site })
    case 'broken_off': return tr("pn.run.WorkLog.pageNeverLoadedBrokenOff", { site })
    case 'not_found': return tr("pn.run.WorkLog.pageNeverLoadedNotFound", { site })
    case 'offline': return tr("pn.run.WorkLog.pageNeverLoadedOffline", { site })
    case 'insecure': return tr("pn.run.WorkLog.pageNeverLoadedInsecure", { site })
    case 'blocked': return tr("pn.run.WorkLog.pageNeverLoadedBlocked", { site })
    case 'crashed': return tr("pn.run.WorkLog.pageNeverLoadedCrashed", { site })
    default: return tr("pn.run.WorkLog.pageNeverLoadedFailed", { site })
  }
}

/** U2-22: the repeat guard pauses Acira's ACTIONS; the model then writes what it found, so while the run is still going it never says "stopped". */
const STUCK_TPLS = new Set(['notice.stuck', 'run.stuck'])
export const isStuckNotice = (e: { tpl: string }): boolean => STUCK_TPLS.has(e.tpl)

export function noticeText(e: Extract<RunEvent, { type: 'notice' }>, live = false): string {
  if (live && isStuckNotice(e)) return tr("pn.run.WorkLog.aciraKeptRepeatingTheSame")
  return NOTICE_TEXT[e.tpl]?.(e.values ?? {}) ?? tr("pn.run.WorkLog.aciraHasANoteAbout")
}

function builtinEventRow(item: Extract<TimelineItem, { kind: 'event' }>, hidden: Set<string>, who: (p: ProfileRef) => ReactNode, live = false): Row | null {
  const e = item.event
  switch (e.type) {
    case 'quarantine.opened':
      if (hidden.has(e.caseId)) return null
      return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral"><span className="ap-step__icon"><AgentLights state={live ? 'reading' : 'stopped'} size={13} label={tr("qn.checking")} /></span><span className="ap-step__text">{tr("pn.run.WorkLog.checkingAnUnfamiliarActionNothing")}</span></li> }
    case 'quarantine.decided': {
      const d = e.summary.decision
      const rules = listFacts(d.ruleIds)
      const secs = (e.summary.latencyMs / 1000).toFixed(1)
      const tone: StepTone = d.outcome === 'block' ? 'blocked' : d.outcome === 'ask_user' ? 'neutral' : 'ok'
      const text = d.outcome === 'allow' ? tr("pn.run.WorkLog.checkedAndClearedS", { rules: rules ? ` by ${rules}` : '', secs: secs }) : d.outcome === 'block' ? tr("pn.run.WorkLog.blockedAfterACheck", { rules: rules ? ` by ${rules}` : '' }) : tr("pn.run.activity.checkedNeedsYourDecision")
      return { key: item.key, count: 1, node: <li className="ap-step" data-tone={tone}><span className="ap-step__icon">{tone === 'ok' ? <ShieldCheck size={16} className="a-tick" /> : TONE_ICON[tone]}</span><span className="ap-step__text">{text}</span>{who(e.summary.profile)}</li> }
    }
    case 'takeover':
      if (e.state === 'requested') return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral"><span className="ap-step__icon"><Hand size={16} /></span><span className="ap-step__text">{tr("pn.run.activity.aciraAskedForYourHelp")}</span>{who(e.profile)}</li> }
      return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral"><span className="ap-step__icon"><Hand size={16} /></span><span className="ap-step__text">{e.state === 'user_control' ? tr("say.audit.takeover_you") : tr("pn.run.activity.youHandedControlBack")}</span>{who(e.profile)}</li> }
    case 'notice': {
      // an info note with no words of its own ("the test click left nothing behind") is bookkeeping, not a line in the person's thread
      // R101 W-UX: a note with no words of its own is never shown, warning or not: "Acira has a note about this task." told the person nothing
      // they could act on (it was notice.sentinel_blocked, repeated per blocked page request, whose block line is already in the thread)
      if (!NOTICE_TEXT[e.tpl]) return null
      // R101 W-GAPS-B2: a hand-over is a line of the THREAD (run/TaskStopLine.tsx), not a row inside the fold that closes when the run ends: one line, never two
      if (e.tpl === 'notice.signin_limit' || e.tpl === 'notice.content_local' || e.tpl === 'notice.kill_paused' || e.tpl === 'notice.network_restored' || e.tpl === 'notice.network_unproven' || e.tpl === 'notice.page_never_loaded' || e.tpl === 'notice.site_refusing' || e.tpl === 'guard.away' || e.tpl === 'guard.back') return null
      // POLISH: "{agent} hasn't answered yet / its service is busy" is the live line's sentence (with Keep waiting / Stop / Choose another AI): said once, there. The ledger keeps the engine's notice (Activity, Audit).
      if (e.tpl === 'acp.slow') return null
      // INJ10: a dropped request of the page with no data reason: told in the run details (receipt), not here
      if (isQuietCareful(e)) return null
      // W-GAPS-C2 / FIX-1: the FIRST refused browser prompt of the task is ONE quiet line of the THREAD (run/TaskStopLine.tsx), not a row in this fold that closes when the run ends; the rest stay in Activity and Audit
      if (e.tpl.startsWith('notice.prompt_')) return null
      // R101 W-RULES C: words that sounded like a rule change but could not be read: one quiet line with a small "Open Rules" (the sheet of this chat)
      if (e.tpl === 'notice.rules_open') return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral" data-rules-open><span className="ap-step__icon">{TONE_ICON.neutral}</span><span className="ap-step__body"><span className="ap-step__text">{noticeText(e)}</span><button type="button" className="ap-link-btn" data-testid="open-rules" onClick={() => openRulesSheet(e.chatId)}>{tr('rn.rulesOpenAction')}</button></span></li> }
      // 14.11 Insider 2: words about the agent's own things typed while a task of this chat works: the run block draws the answer in view under the task (RunBlock OwnAnswers), not in this log
      if (e.tpl === 'notice.agent_words' || e.tpl === 'notice.schedule_words') return null
      // R101 LEARN: "Acira will not ask this again on <site>. Undo" (Undo forgets the record at once)
      if (e.tpl === 'notice.learned' && typeof e.values?.id === 'string') return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral" data-learned><span className="ap-step__icon">{TONE_ICON.neutral}</span><span className="ap-step__body"><LearnedNotice id={e.values.id} site={String(e.values.site ?? '')} text={noticeText(e)} /></span></li> }
      const limit = planLimitOf(e.tpl, e.values)
      if (limit) return { key: item.key, count: 1, loud: true, node: <li className="ap-step" data-tone="neutral"><span className="ap-step__icon">{TONE_ICON.neutral}</span><span className="ap-step__body"><PlanLimitNotice limit={limit} max={planLimitMax(e.values)} /></span></li> }
      if (isCostLimitNotice(e)) return { key: item.key, count: 1, loud: true, node: <li className="ap-step" data-tone="unknown" data-cost-limit><span className="ap-step__icon">{TONE_ICON.unknown}</span><span className="ap-step__body"><span className="ap-step__text">{noticeText(e)}</span><button type="button" className="ap-link-btn" onClick={() => openSettings('model')}>{tr("pn.model.SpendingLimits.spendingLimits")}</button></span></li> }
      // U1-33: a retry is not an alarm: it reads in the thread's own ink, not the caution amber
      const retry = e.tpl === 'notice.provider_retry'
      return { key: item.key, count: 1, ...(retry ? { latest: 'provider_retry' } : {}), ...(e.level === 'info' || retry ? {} : { loud: true }), node: <li className="ap-step" data-tone={e.level === 'info' || retry ? 'neutral' : 'unknown'} data-prose={e.level === 'info' || retry ? undefined : ''}><span className="ap-step__icon">{CAREFUL_TPLS.has(e.tpl) ? <ShieldWarn size={16} /> : TONE_ICON[e.level === 'info' || retry ? 'neutral' : 'unknown']}</span><span className="ap-step__text">{noticeText(e, live)}</span></li> }
    }
    case 'grant.changed': {
      // GRT-4: one grant, one row, where the decision happened: "You allowed Work for this task (read pages)". "Used" adds nothing; an end says so.
      if (e.change === 'used') return null
      const g = e.grant
      const what = g.ops.length > 0 && g.ops.every(o => o === 'read') ? 'read pages' : g.ops.includes('commit') ? tr("pn.run.WorkLog.readPagesAndActIncluding") : 'read pages and act'
      const text = e.change === 'created' ? tr("pn.run.WorkLog.youAllowed", { name: g.target.name, task: g.scope === 'saved' ? 'from now on' : 'for this task', what: what }) : tr("pn.run.WorkLog.accessTo", { name: g.target.name, ended: e.change === 'revoked' ? 'was removed' : 'ended' })
      return { key: item.key, count: 1, node: <li className="ap-step" data-tone="neutral"><span className="ap-step__icon">{TONE_ICON.neutral}</span><span className="ap-step__text">{text}</span></li> }
    }
    default: return null
  }
}

/** The held step's words: "Holding 'Go' until you decide" (the quoted target of the summary, else the action). */
export function heldText(summary: string): string {
  const target = /['‘“"]([^'’”"]{1,60})['’”"]/.exec(stripInvisible(summary))?.[1]
  return target ? tr("pn.run.WorkLog.holdingUntilYouDecide", { target: target }) : tr("pn.run.WorkLog.holdingThisActionUntilYou")
}

/** Events drawn as their own cards outside the fold (they need the user or deserve space). */
export const CARD_EVENT_TYPES: ReadonlyArray<RunEvent['type']> = ['card', 'grant.requested', 'lease.requested', 'memory.proposed', 'schedule.proposed', 'integration.nudge']

/** Audit tooltip for a step: who decided, which rules fired, what reached the page. Fixed words and rule ids only. */
export function stepDetails(s: StepEvent): string {
  const who = s.decidedBy === 'user' ? tr("pn.replay.plan.youDecided") : s.decidedBy === 'phone' ? tr("pn.run.activity.youDecidedOnYourPhone") : s.decidedBy === 'quarantine_engine' ? tr("pn.run.WorkLog.safetyCheckDecided") : s.decidedBy === 'stop' ? tr("al.ans.stop") : s.decidedBy === 'rule' ? tr("pn.run.activity.aRuleDecided") : ''
  const delivery = s.delivery === 'done' ? tr("pn.run.stepDetails.done") : s.delivery === 'not_sent' ? tr("pn.run.stepDetails.notSent") : tr("pn.run.stepDetails.unconfirmed")
  return [who, s.ruleIds?.length ? tr("pn.run.stepDetails.rules", { ids: listFacts(s.ruleIds) }) : '', delivery].filter(Boolean).join(' · ')
}

/** UX pass FB (U2-06): an attempt the engine refused before it had any facts ("Tried a step") is named by what it tried, and said quietly: it is not work. */
export function refusedText(tool: string): string {
  const t = tool.toLowerCase()
  const id = /click|press_button/.test(t) ? 'refusedClick' : /type|fill|input/.test(t) ? 'refusedType' : /select|choose/.test(t) ? 'refusedChoose' : /press|key/.test(t) ? 'refusedPress' : /navigate|goto|open_url/.test(t) ? 'refusedOpen' : /tab/.test(t) ? 'refusedTab' : /upload|attach/.test(t) ? 'refusedAttach' : /download/.test(t) ? 'refusedDownload' : /scroll/.test(t) ? 'refusedScroll' : /hover|focus/.test(t) ? 'refusedReach' : 'refusedStep'
  return tr(`pn.run.WorkLog.${id}` as MessageId)
}
const isRefusedAttempt = (s: StepEvent): boolean => s.delivery === 'not_sent' && s.kind === 'meta' && s.summary === 'Tried a step' // i18n-ignore: the core's own summary, compared
/** Steps that only look at a page: runs of them are one row ("Looked at the page (4×)"), whatever mix of look / read / search they were. */
const LOOKING = new Set<StepEvent['kind']>(['read', 'snapshot', 'grep', 'screenshot', 'diff'])
// DSNB10: ONE count of steps (run/stepCount.ts): what happened, less the agent's own bookkeeping; the same number in the running view, the end line and the details
export { countsAsStep }

export function buildRows(run: RunView, multiProfile: boolean): Row[] {
  void multiProfile
  return buildAll(run, false).rows
}

/** RULED 14 Dec 2026 (founder: too much jargon, fold it): what a RUNNING run's safety notes add up to (the cases that were checked and cleared, the page requests skipped, the requests held), kept out of the timeline and shown as ONE quiet line. */
export interface ProtectionTally { ok: number; calm: number; effect: number; total: number; firstCalm?: Extract<RunEvent, { type: 'quarantine.decided' }>; firstEffect?: Extract<RunEvent, { type: 'quarantine.decided' }> }

/** The rows of the timeline, the rows that stay visible while it is folded, and (with `fold`, while the run is live) the safety notes that left the timeline. Nothing is dropped from the run's record. */
export function buildAll(run: RunView, fold: boolean): { rows: Row[]; loud: Row[]; protection: ProtectionTally } {
  const protection: ProtectionTally = { ok: 0, calm: 0, effect: 0, total: 0 }
  const loud: Row[] = []
  const reg = getRegistry()
  const decided = new Set<string>()
  for (const t of run.timeline) if (t.kind === 'event' && t.event.type === 'quarantine.decided') decided.add(t.event.summary.caseId)
  // Q-UX: a help request arrives as a notice AND a takeover event; the takeover row (with the profile) is enough.
  const helpTakeover = run.timeline.some(t => t.kind === 'event' && t.event.type === 'takeover' && t.event.state === 'requested')
  // RULED 14 Dec 2026: the agent's hand-over request ("Asked you to take over", its step) and the notice that it asked for help are ONE row, whichever of the two events the run carries
  const helpAsked = helpTakeover || run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.help_requested')
  // UX-4: while a check holds a click (a quarantine case is open and undecided), its step does not say it was done.
  const open = new Set<string>()
  for (const t of run.timeline) if (t.kind === 'event') { if (t.event.type === 'quarantine.opened') open.add(t.event.caseId); else if (t.event.type === 'quarantine.decided') open.delete(t.event.summary.caseId) }
  const trialWaiting = Object.values(run.approvals).some(a => !a.resolved && !!a.request.trial)
  const heldKey = (open.size > 0 || trialWaiting) && !isTerminal(run.state)
    ? ([...run.timeline].reverse().find(t => t.kind === 'step' && t.step.verdict === 'quarantine') ?? (trialWaiting ? [...run.timeline].reverse().find(t => t.kind === 'step' && t.step.kind === 'click') : undefined))?.key
    : undefined
  // Lead (calm log): the account badge shows where an account first acts and wherever it changes; a repeat keeps the badge for
  // assistive tech and the tooltip (every step still names its account, PRO-2), but draws nothing.
  // 96 §10 (craft): no avatar on step rows. The run's home account (the first that acts) is never drawn; another account is named
  // once, as quiet text, where it first acts and where it changes. Every step still names its account for assistive tech (PRO-2).
  let shownProfile: string | undefined
  let homeProfile: string | undefined
  const who = (p: ProfileRef): ReactNode => {
    const repeat = shownProfile === p.profileId
    homeProfile ??= p.profileId
    shownProfile = p.profileId
    return <span className="ap-step__who" data-repeat={repeat || undefined} data-home={p.profileId === homeProfile || undefined}><ProfileBadge profile={p} /></span>
  }
  // APQ-12: "Always ask before this" is not a denial: the action did not run and the rule was saved. The approval's own record row says so
  // (B4's AnsweredRecord); the step it held does not also read "Denied ... You said no".
  const notNow = new Set<string>()
  {
    const open: Array<{ actionClass?: string }> = []
    for (const t of run.timeline) {
      if (t.kind === 'approval') {
        const a = run.approvals[t.approvalId]
        if (a?.resolved && ['ask_element', 'never_element', 'always_site'].includes(a.resolved.choice)) open.push({ actionClass: a.request.actionClass })
      } else if (t.kind === 'step' && stepTone(t.step) === 'denied') {
        const i = open.findIndex(o => !o.actionClass || !t.step.actionClass || o.actionClass === t.step.actionClass)
        if (i >= 0) { open.splice(i, 1); notNow.add(t.key) }
      }
    }
  }
  // FIX4 (c18a): a plain "no" was printed three times (the step "Asked to ...: you said no", its rule line "You said no", the record "You denied: ..."). The step already says it, so it
  // is the one line: no rule line under it, and no second record for the same answer (a "no, with a note" keeps its record: the note is new).
  const saidNoOnStep = (st: { say?: { id: string } }) => st.say?.id === 'say.step.out.denied'
  const toldNo = new Set<string>()
  {
    const open: Array<{ id: string; actionClass?: string }> = []
    for (const t of run.timeline) {
      if (t.kind === 'approval') {
        const a = run.approvals[t.approvalId]
        if (a?.resolved?.choice === 'deny') open.push({ id: t.approvalId, actionClass: a.request.actionClass })
      } else if (t.kind === 'step' && stepTone(t.step) === 'denied' && saidNoOnStep(t.step)) {
        const i = open.findIndex(o => !o.actionClass || !t.step.actionClass || o.actionClass === t.step.actionClass)
        if (i >= 0) { toldNo.add(open[i]!.id); open.splice(i, 1) }
      }
    }
  }
  // QUA-4: the click a quarantine check makes in its sandbox is logged as a click step ("Clicked button Go"), right after the question it raised.
  // When the person said no, the approval's record row is the one row of that decision (the sandbox click is not shown as an action);
  // otherwise it reads "Tried ... in a sandbox", never as if the button had been pressed on the page.
  const trialStep = new Map<string, 'drop' | 'tried'>()
  {
    let held: ApprovalView | undefined
    for (const t of run.timeline) {
      if (t.kind === 'approval') { const a = run.approvals[t.approvalId]; held = a?.request.trial ? a : undefined }
      else if (t.kind === 'step' && held && t.step.kind === 'click' && (!held.resolved || t.at <= held.resolved.at + 1500)) {
        const denied = !!held.resolved && ['deny', 'deny_note', 'ask_element', 'never_element', 'expired', 'cancelled_by_stop', 'stale'].includes(held.resolved.choice)
        if (denied) trialStep.set(t.key, 'drop')
        else if (held.resolved || isTerminal(run.state)) trialStep.set(t.key, 'tried')
        held = undefined
      }
    }
  }
  const rows: Row[] = []
  // UX pass FB (U2-05): an answered question is a quiet sub-line UNDER the step it let through (it used to sit above it, as a row that looked like an action)
  let deferred: Row[] = []
  const flushDeferred = (underStep = false) => { for (const d of deferred) rows.push(underStep ? { ...d, sub: true } : d); deferred = [] }
  for (const item of run.timeline) {
    let row: Row | null = null
    if (helpTakeover && item.kind === 'event' && item.event.type === 'notice' && item.event.tpl === 'notice.help_requested') continue
    if (item.kind === 'step' && (notNow.has(item.key) || trialStep.get(item.key) === 'drop')) continue
    // RULED 14 Dec 2026 (founder: too much jargon, fold it): the agent's bookkeeping ("Updated the progress list", "Proposed rules for this task") is no row, and its hand-over request is the take-over event's one row
    if (item.kind === 'step' && (isBookkeeping(item.step) || (helpAsked && isHandOverStep(item.step)))) continue
    // RULED 14 Dec 2026: while the run is live, the notes of Acira's own protection (cleared, skipped, held) are ONE quiet line with a count, not a row each; a block of an action, a stop and a question stay rows
    if (fold && item.kind === 'event' && item.event.type === 'quarantine.decided') {
      const kind = protectionOf(item.event.summary)
      if (isFoldedProtection(kind)) {
        protection[kind as 'ok' | 'calm' | 'effect'] += 1
        protection.total += 1
        if (kind === 'calm') protection.firstCalm ??= item.event
        if (kind === 'effect') protection.firstEffect ??= item.event
        continue
      }
    }
    // 14.11 (review): while the run works, the progress of a check of an action is the live line's words ("Checking this action..."), never a row: its row draws nothing once a later stage or the decision supersedes it
    // (and for its first moments), and these empty rows took the places of the last steps: the list of the last steps looked empty for seconds, a gap held at its height
    if (fold && item.kind === 'event' && item.event.type === 'quarantine.opened') continue
    if (item.kind === 'step') {
      const s = item.step
      const tone = stepTone(s)
      // AC-10: with helpers running, every step says which helper it belongs to (the lead's own steps stay unlabelled)
      const helper = Object.keys(run.workers).length > 0 && s.workerId !== 'root' && run.workers[s.workerId] ? helperLabel(run.workers[s.workerId]!) : undefined
      const hx: Pick<Row, 'helper' | 'lead'> = helper ? { helper: { id: s.workerId, label: helper } } : { lead: true }
      // R101 WORDING: a stop by the isolated safety check is not a rule: its sentence says who stopped it, so no "Rule:" line and no second "Blocked" chip
      const byCheck = s.decidedBy === 'quarantine_engine'
      const showRule = (tone === 'blocked' || tone === 'denied') && !(tone === 'blocked' && byCheck) && !(tone === 'denied' && saidNoOnStep(s))
      const refused = isRefusedAttempt(s)
      const looking = tone === 'ok' && LOOKING.has(s.kind) && !s.file
      row = refused ? {
        key: item.key, count: 1, ...hx, text: tr("pn.run.WorkLog.refused", { tool: s.tool, profileId: s.profile.profileId, workerId: s.workerId }),
        node: <li className="ap-step" data-tone="neutral" data-refused data-kind={s.kind} data-delivery={s.delivery} title={tr("pn.run.WorkLog.aciraTriedThisAndIt")}><span className="ap-step__icon" /><span className="ap-step__body"><span className="ap-step__text">{refusedText(s.tool)}</span></span>{who(s.profile)}</li>,
      } : {
        key: item.key, count: 1, ...hx, text: looking ? `looking:${s.profile.profileId}:${s.workerId}` : `${tone}:${stripInvisible(s.summary)}:${s.profile.profileId}:${s.workerId}`, batch: s.batch, ...(tone === 'blocked' || tone === 'denied' || tone === 'unknown' ? { loud: true } : {}), ...(item.key === heldKey ? { waiting: true } : {}),
        node: (
          <li className="ap-step" data-tone={item.key === heldKey ? 'waiting' : tone} data-kind={s.kind} data-delivery={s.delivery} title={stepDetails(s)}>
            <span className="ap-step__icon">{item.key === heldKey ? <AgentLights state="needs" size={16} /> : (tone === 'ok' || tone === 'blocked') && stepProtection(s) ? PROTECTION_ICON[stepProtection(s)!] : (TONE_ICON[tone] ?? KIND_ICON[s.kind ?? ''] ?? null)}</span>
            <span className="ap-step__body">
              <span className="ap-step__text">{trialStep.get(item.key) === 'tried' ? tr("pn.run.WorkLog.triedInASandboxNothing", { button: /['‘“"]([^'’”"]{1,60})['’”"]/.exec(stripInvisible(s.summary))?.[0] ?? 'the button' }) : tone === 'blocked' ? (byCheck ? <>{stepWords(s)}</> : <><Verdict word="blocked" />{stepWords(s)}</>) : tone === 'denied' ? <><Verdict word="denied" />{stepWords(s)}</> : item.key === heldKey ? heldText(s.summary) : tone === 'unknown' ? tr("pn.run.WorkLog.outcomeNotConfirmed", { s: stepWords(s) }) : stepWords(s)}</span>
              {showRule && <span className="ap-step__rule">{tone === 'denied' ? tr("say.answer.deny") : tr("pn.chat.Composer.rule", { label: s.overLimit ? tr('say.step.rule.limit') : ruleLabel(s.ruleIds, s.actionClass), button: '' })}</span>}
            </span>
            {who(s.profile)}
          </li>
        ),
      }
    } else if (item.kind === 'approval') {
      const a = run.approvals[item.approvalId]
      if (a) {
        row = {
          key: item.key, count: 1,
          node: a.resolved && toldNo.has(item.approvalId)
            ? null
            : a.resolved
            ? <li className="ap-step ap-step--sub" data-tone={['deny', 'deny_note'].includes(a.resolved.choice) ? 'denied' : ['ask_element', 'never_element', 'withdrawn'].includes(a.resolved.choice) ? 'neutral' : 'ok'}><span className="ap-step__icon" /><AnsweredRecord approval={a} /></li>
            : a.request.trial && heldKey ? null
            : <li className="ap-step" data-tone="waiting"><span className="ap-step__icon"><AgentLights state="needs" size={16} /></span><span className="ap-step__text">{renderApproval(a.request).title}</span>{who(a.request.profile)}</li>,
          ...(!a.resolved && !(a.request.trial && heldKey) ? { waiting: true } : {}),
        }
      }
    } else if (item.event.type === 'grant.requested') {
      // APQ-9: an open account request is a wait like any approval: the same bold "Waiting for you" row in the fold (the card is in the dock)
      if (run.pendingGrant?.seq === item.event.seq) row = { key: item.key, count: 1, waiting: true, node: <li className="ap-step" data-tone="waiting"><span className="ap-step__icon"><AgentLights state="needs" size={16} /></span><span className="ap-step__text">{tr("pn.run.WorkLog.waitingForYouAccountAccess")}</span></li> }
    } else if (item.event.type === 'schedule.fired') {
      continue // RULED 25 Dec 2026 (F11): it stands above the run with its day and time (RunBlock), not among its steps
    } else if (!CARD_EVENT_TYPES.includes(item.event.type)) {
      const Custom = reg.eventRenderers[item.event.type]
      row = Custom
        ? { key: item.key, count: 1, ...(item.event.type === 'quarantine.decided' && protectionOf(item.event.summary) === 'danger' ? { loud: true } : {}), node: <li className="ap-step ap-step--custom"><ErrorBoundary label={tr("pn.run.WorkLog.thisStep")}><Custom event={item.event} chatId={run.chatId} runId={run.runId} runState={run.state} /></ErrorBoundary></li> }
        : builtinEventRow(item, decided, who, !isTerminal(run.state))
    }
    if (!row) continue
    // an answered question waits for the step it let through (or for the end of the run), then follows it
    if (item.kind === 'approval' && run.approvals[item.approvalId]?.resolved) { deferred.push(row); continue }
    // anything that is not a step ends the wait: a notice, a check or a still-open question is drawn in order, after the answered ones
    if (item.kind !== 'step') flushDeferred()
    const prev = rows[rows.length - 1]
    // the provider-retry line is one line that updates ("attempt 2 of 3" replaces "attempt 1 of 3"), never a wall of them
    if (row.latest && prev?.latest === row.latest) { rows[rows.length - 1] = row; continue }
    // Collapse consecutive identical steps ("Read the page x3"); never across a question that belongs to the next one.
    if (deferred.length === 0 && prev && row.text && prev.text === row.text) { prev.count += 1; continue }
    rows.push(row)
    if (row.loud) loud.push(row)
    if (item.kind === 'step') flushDeferred(true)
  }
  flushDeferred()
  return { rows: groupBatches(rows), loud, protection }
}

/** Steps of one act.steps batch are drawn under a single heading. An approval or check that sits between two steps of the batch stays
 *  inside it; whatever follows the batch's last step stays outside. */
function groupBatches(rows: Row[]): Row[] {
  const out: Row[] = []
  let group: { id: string; info: BatchInfo; members: Row[]; tail: Row[] } | undefined
  const close = () => {
    if (!group) return
    const { id, info, members, tail } = group
    const seen = members.reduce((n, r) => n + (r.batch ? r.count : 0), 0)
    out.push({
      key: `batch:${id}`, count: 1,
      node: (
        <li className="ap-batch" data-batch-id={id}>
          <BatchHeading batch={info} seen={seen} />
          <ul className="ap-batch__list" aria-label={tr("pn.run.WorkLog.stepsInThisBatch")}>{withHelperHeads(members)}</ul>
        </li>
      ),
    })
    out.push(...tail)
    group = undefined
  }
  for (const r of rows) {
    const b = isGroupedBatch(r.batch) ? r.batch : undefined
    if (b) {
      if (group && group.id === b.id) { group.members.push(...group.tail, r); group.tail = [] } else { close(); group = { id: b.id, info: b, members: [r], tail: [] } }
    } else if (group && r.sub) { group.members.push(...group.tail, r); group.tail = [] } else if (group && !r.text) group.tail.push(r)
    else { close(); out.push(r) }
  }
  close()
  return out
}

/** A finished task has ONE line for everything it did; what else there is to say about the work is inside it (RunBlock.tsx, ResultFooter). None for a run that did nothing. */
export const foldsWork = (run: RunView): boolean => isTerminal(run.state) && !(run.state === 'error' && stepCountOf(run) === 0) && run.timeline.some(t => t.kind === 'step')

export function WorkLog({ run, narration, answering, interim, slot, checklist, more }: { /** what else belongs to the work (helpers, rules, tabs, what it is based on): the last part of the opened line */ more?: ReactNode;  run: RunView; /** DSNB13c (REAL53): an earlier text of the run that the final answer did not repeat (quiet note, shown when the block is open) */ interim?: string; /** END1: the checklist of a finished task whose steps are all ticked: it folds into this row and opens with it (RunBlock) */ checklist?: ReactNode; /** DSNB10 4: the quiet second word at the right end of a working run's step count row (the rules line of its plan card, from RunBlock) */ tail?: ReactNode; /** RULED 14 Dec 2026: the block that sits between the live line and the folded steps (the parallel helpers' block mounts here, from RunBlock) */ slot?: ReactNode; /** DSNB10 2: (the helpers of a LIVE run are rows of its own step list now; a finished run keeps its Subagents block above the fold, from RunBlock) */ /** the model's latest words while it works (90 §3: they feed the live line) */ narration?: string; /** THR-1: the model is writing its answer right now: the answer itself is on screen, so the live line and its loader give way to it */ answering?: boolean }) {
  const live = !isTerminal(run.state)
  // DSNB8 B1: a log that was live in this view settles once when it ends (a finished run opened from the history does not animate)
  const sawLive = useRef(false)
  if (live) sawLive.current = true
  // RULED 14 Dec 2026 (founder: "way too much jargon ... a drop down rather than the whole thing"): the steps are folded behind ONE row while Acira works, like a finished run's; only a person who chose
  // "Expanded" in Settings > Acira > Behaviour (B8's key, stored only once chosen) sees them open. Their own click on the row holds for the run (`touched`). A finished run's fold is closed either way.
  const expandedWhileLive = useApp(s => s.settings['behaviour.stepsExpanded'] === 'expanded')
  const [open, setOpen] = useState(live && expandedWhileLive)
  // MOTION-A row 4: for its first half second an opened log lets its rows arrive 40 ms apart (six rows deep at most; CSS in ui/motion/a-motion.css); after that a step that arrives live is never delayed
  const [opening, setOpening] = useState(open)
  useEffect(() => {
    if (!open) { setOpening(false); return }
    setOpening(true)
    const t = window.setTimeout(() => setOpening(false), 500)
    return () => window.clearTimeout(t)
  }, [open])
  const rootRef = useRef<HTMLDivElement>(null)
  // "Everything it did" on the page's sheet in the box unfolds this task's steps where they are
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<{ runId: string }>).detail?.runId !== run.runId) return; setTouched(true); setOpen(true); rootRef.current?.scrollIntoView?.({ block: 'nearest' }) }
    window.addEventListener(OPEN_WORK_LOG, on)
    return () => window.removeEventListener(OPEN_WORK_LOG, on)
  }, [run.runId])
  // DSNB10 1: the steps of a working block are open: the block's last row stays in view above the dock (until the person scrolls the thread themselves)
  useEffect(() => {
    if (!open || !live) return undefined
    const block = rootRef.current?.closest<HTMLElement>('.ap-slab')
    const scroller = block?.closest<HTMLElement>('.ap-messages')
    return block && scroller ? keepEndInView(block, scroller) : undefined
  }, [open, live])
  const [touched, setTouched] = useState(false)
  const workPics = useWorkPictures(run.runId)
  const [liveText, setLiveText] = useState('') // DSNB1: the live sentence as shown, so the meta line under it does not say the same site twice
  useEffect(() => { if (!touched) setOpen(live && expandedWhileLive) }, [live, touched, expandedWhileLive])
  // THR-2: the clock in the fold counts working time only; it stops while the run waits for the person
  const clock = useRunClock(run)
  // DSNB10 2: while the run works its helpers are rows of this list (state, time, own Stop), their steps under them: ONE helper list
  const helperUI = useHelperList(run, live)
  // Memoized: unchanged rows keep their element identity, so React skips them while the log grows. Past 200 rows only the tail renders.
  const built = useMemo(() => buildAll(run, live), [run.timeline, run.approvals, run.state, live])
  const allRows = built.rows
  const tail = useTail(allRows)
  // RULED 14 Dec 2026: while the steps are folded and the run is live, a block, a denial, an unconfirmed outcome or a warning is still in view (one line each, as it is in the open list); nothing that needs the person is ever behind the fold
  const alerts = live && !open ? built.loud : []
  const rows = tail.visible
  // 21 Dec 2026 (the new design): while it works the chat says two things, the line that holds every step and what it does now; only its helpers, when it has some, keep their rows in view
  const loudKeys = new Set(alerts.map(a => a.key))
  // DSNB10 2: with helpers the lead's own last two steps, then each helper's row with its own last steps under it (two each for one or two helpers, else one)
  const stepsEach = helperUI && helperUI.rows.length <= 2 ? 2 : 1
  const recentNodes: ReactNode[] = helperUI && live
    ? [
      ...withHelperHeads(rows.filter(r => !r.waiting && !loudKeys.has(r.key) && !r.helper).slice(-LEAD_RECENT_WITH_HELPERS)),
      ...helperUI.rows.flatMap(h => [helperUI.head(h.workerId), ...rows.filter(r => r.helper?.id === h.workerId && !r.waiting && !loudKeys.has(r.key)).slice(-stepsEach).map(r => <Fragment2 key={r.key} count={r.count}>{r.node}</Fragment2>)]),
      helperUI.more,
    ]
    : []
  const recentWere = useRef<ReactNode[]>([]) // the helpers' rows as they were: a run that ends folds them away instead of dropping them in one frame
  if (live) recentWere.current = recentNodes
  const profiles = new Set(run.timeline.flatMap(t => (t.kind === 'step' ? [t.step.profile.profileId] : [])))
  // Q-UX (P2): once the run has a receipt, the header counts what the receipt right below it counts (they disagreed: "4 steps" over "3 steps")
  // UX pass FB (U2-06): one count from the first step to the receipt: steps that happened (the receipt's own rule), never refused or denied attempts
  // SMOOTH 9: a receipt that tallied 0 over a log that lists steps counts the log (it said "0 steps" over a log of steps)
  // DSNB10: the ONE count (stepCount.ts): steps that happened, less the agent's own bookkeeping (RULED 14 Dec 2026): the same number here, in the end line and in the details
  const listed = timelineStepCount(run)
  const stepCount = stepCountOf(run)
  // THR-1 / APQ-9: the live line (lights + words) is only for a run that is working; not while it writes its answer, and never while a question waits
  const waiting = live && isBlockedOnPerson(run)
  // RULED 14 Dec 2026: ONE live line at every moment the run works and is not waiting for the person (planning, between steps, while a check of an action runs); never while a card waits, never after the end
  // 14.10: the provider failed and the run waits to try again (notice.provider_retry, the newest event): that is not the answer being written. The words above stay where they are, the block
  // stays open and its live line says it is trying again; it used to fold to "Worked for 1:10" for the whole wait, as if the work were over (a 503 retried for over a minute)
  const tailEvent = run.timeline[run.timeline.length - 1]
  const retrying = live && !!tailEvent && tailEvent.kind === 'event' && tailEvent.event.type === 'notice' && tailEvent.event.tpl === 'notice.provider_retry'
  const showLive = live && (run.state === 'running' || run.state === 'planning' || run.state === 'quarantined') && !waiting && (!answering || retrying)
  // DSNB9: the head says what Acira is doing NOW also while the words of a sentence stream above (its sentence comes from the last step, never from the words above). When those words are the
  // answer (nothing acts for 3 s while they stream) the block folds to "Worked for ..." in one move and stays folded until the next step: nothing jumps when the run ends a moment later.
  const idleMs = useQuietMs(run)
  const hasStep = run.timeline.some(t => t.kind === 'step')
  const writingNow = live && !waiting && !retrying && answering === true && hasStep && idleMs >= NOW_WHILE_WORDS_MS
  const writingAt = useRef<number | null>(null)
  if (!live || waiting || retrying) writingAt.current = null
  else if (writingNow && writingAt.current === null) writingAt.current = listed
  else if (writingAt.current !== null && writingAt.current !== listed) writingAt.current = null
  const writing = writingAt.current !== null
  const showNow = live && !showLive && (run.state === 'running' || run.state === 'quarantined') && !waiting && answering === true && !writing && hasStep
  // the steps fold: a run that ends lets its recent steps fold away in 260 ms instead of vanishing (no jump when the answer starts). Known in the very render the run ends in (no frame in between).
  const [leaving, setLeaving] = useState(false)
  const [wasLive, setWasLive] = useState(live)
  if (wasLive !== live) { setWasLive(live); if (!live && sawLive.current) setLeaving(true) }
  // DSNB13c: the list of the last steps holds the tallest size it reached while the task works (and for the 300 ms it folds away): it never shrinks and grows back (run/heightRatchet.ts)
  const holdRecent = useHeightRatchet(live || leaving)
  useEffect(() => {
    if (!leaving) return undefined
    const t = window.setTimeout(() => setLeaving(false), 300)
    return () => window.clearTimeout(t)
  }, [leaving])
  // 98 D19: the run's facts (the recording dot and the clock; Revoke, Take over / Watch on intent) sit on the live line's own row, the helpers' block under it
  const headWas = useRef(false)
  if (live) headWas.current = showLive || showNow
  const ending = leaving && !live && headWas.current // the 300 ms the head folds away in (when it was drawn): it keeps the sentence it had
  const liveGroup = (live && (showLive || showNow || run.state === 'quarantined' || (answering && run.state === 'running'))) || ending
    ? <div className="ap-live-group">{(showLive || showNow || ending) && <LiveLine run={run} narration={showNow || ending ? undefined : narration} onText={setLiveText} now={showNow || ending} />}<LiveMeta run={run} liveText={showLive || showNow ? liveText : undefined} head={showLive || showNow} /></div>
    : null
  // RULED 14 Dec 2026: the safety notes of a LIVE run (cleared, skipped, held) are ONE quiet line under the live line, with a count and a drop-down
  const protectionLine = live && built.protection.total > 0 ? <ProtectionFold tally={built.protection} run={run} /> : null
  const liveHelpers = helperUI ? <ul className="ap-log__list ap-recent" data-helpers="" aria-label={tr("bt.steps")}>{helperUI.rows.map(h => helperUI.head(h.workerId))}{helperUI.more}</ul> : null
  // 98 §B planning / THR-1 Thinking: before the first step there is no fold yet, only the live line (in the same frame the block keeps when the first step comes: nothing is mounted twice)
  if (rows.length === 0 && (run.state === 'planning' || (run.state === 'running' && !waiting))) {
    return liveGroup || protectionLine || slot || liveHelpers
      ? <div className="ap-log" data-live="true" data-bare={(!showLive && !showNow && !liveHelpers) || undefined}><div className="ap-fold"><div className="ap-fold__in">{liveHelpers}{protectionLine}{slot}{liveGroup}</div></div></div>
      : null
  }
  if (rows.length === 0 && (!live || run.state === 'awaiting_rules')) return null
  // a run that failed before it did anything has no work to fold: "Worked for 0:43 · 0 steps" was filler (the card says what happened, the receipt line the time)
  // R101 final (QA P1 #7): the same for a plain answer. A finished run that did not touch a page at all (no step, not even a refused one) has nothing to fold: "Worked for 0:00 · 0 steps" above every answer to a question was clutter
  if ((run.state === 'error' && stepCount === 0) || (!live && stepCount === 0 && !run.timeline.some(t => t.kind === 'step'))) return null
  const steps = tr('al.n.step', { count: stepCount })
  // THR-1/2 states of the fold: 5 steps (the clock is on the live line) / Waiting for you · 0:14 · 2 steps / Worked for 2:10 · 14 steps
  // U2-22: after the repeat guard paused its actions the run is only writing up where it got stuck: the header says that, not "Working"
  const wrapping = live && run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && isStuckNotice(t.event))
  // 22 Dec 2026 (the drawing: "Found 38 prints, kept three" over what it does now): while it works the line says what it did last, in the step's own words, and the live line under it what it does
  // now; the count is the line's title. The step the live line speaks of is not said twice: the line names the one before it (with one step so far, the count). A step that was held, refused or
  // not confirmed never stands here (it has its own row in view).
  const doneSteps = run.timeline.flatMap(t => (t.kind === 'step' && stepTone(t.step) === 'ok' && countsAsStep(t.step) && !isRefusedAttempt(t.step) && (t.step.workerId === 'root' || !run.workers[t.step.workerId]) ? [t.step] : []))
  const lastDone = live && doneSteps.length >= 2 ? stepWords(doneSteps[doneSteps.length - 2]!) : undefined
  const earlier = live ? doneSteps.slice(Math.max(0, doneSteps.length - 4), Math.max(0, doneSteps.length - 2)).map(s => stepWords(s)) : []
  // "4 steps, 23 seconds"; the exact clock is the line's title
  const took = tr('pn.au.took', { steps, time: spokenDuration(workedMs(run)) })
  // RULED 25 Dec 2026 (review round, small b and c): a scheduled run that stopped before a step that needs the person (or one that could not be checked) says that here, in one sentence, once: this line had "Paused after 4 seconds,
  // 5 steps" and the line under it "Needs you It stopped at a step that needs you ...", with two different marks. How long and how many steps is the line's title.
  const how = live ? undefined : endedAs(run)
  const endSays = how === 'needs_you' ? needsLine(needsOfRun(run)) : how === 'away' ? tr('pn.schedules.run.awayLine') : undefined
  // 21 Dec 2026: "Waiting for you · 1 step", and once it has worked a second or more "Waiting for you · 2 steps, 23 seconds" (the words of the finished line; never a clock at 0:00)
  const label = waiting ? (stepCount === 0 ? tr("pn.au.waiting", { steps: '' }).replace(/\s*·\s*$/, '') : tr("pn.au.waiting", { steps: workedMs(run) >= 1000 ? took : steps }))
    : live ? (wrapping ? `${tr("pn.run.WorkLog.wrappingUp")} · ${clock.worked} · ${steps}` : writing ? took : lastDone ?? steps)
      : endSays !== undefined ? endSays
      // U2-26: a run that did not finish says so in its header too, the way the receipt does: "Stopped after 0:55 · 42 steps" (the thread's stopped line adds what was sent)
      : run.state === 'done' && stepCount > 0 ? took : stepCount > 0 ? tr('pn.au.endedTook', { ended: endedLabel(run.state, endedByAcira(run) !== undefined), time: spokenDuration(workedMs(run)), steps }) /* 21 Dec 2026: a task that stopped has the same one quiet line, "Stopped after 9 seconds, 3 steps" */ : workedMs(run) < 1000 ? tr('pn.replay.ReplayView.whatHappened') /* "Worked for 0:00" said nothing: the line names what is inside it */ : `${endedLabel(run.state, endedByAcira(run) !== undefined)} ${spokenDuration(workedMs(run))}` // DSNB1 (DSN2 F-11): never "· 0 steps" over rows that are notes, not steps; STOP1: "Stopped" is the person's own Stop; Acira's own end reads "Paused"
  // one block folds to its one line: while it waits for the person (until they open it) and while the answer is written
  const folded = live && ((waiting && !open) || writing)
  const toggle = (
    <button type="button" className="ap-log__toggle" aria-expanded={open} title={endSays !== undefined ? took : label === took ? `${endedLabel('done')} ${clock.worked} · ${steps}` : lastDone !== undefined && label === lastDone ? steps : undefined} onClick={() => { setTouched(true); setOpen(o => !o) }}>
      {/* REVIEW H13: a run that waits for the person has the agent's own "needs you" sign here, never the tick of a finished step; H12: a line that is not done (wrapping up, or the answer being written) has no tick either.
          The sign takes the tick's place (18 px, the same margin), so the words do not move when the state changes. */}
      {waiting || (!live && hasOpenOffer(run)) ? <Sign state="ask" size={18} reducedMotion={reducedMotion()} className="ap-lights ap-log__done" />
        : live && (wrapping || writing) ? <Sign state="work" size={18} reducedMotion={reducedMotion()} className="ap-lights ap-log__done" />
        : live || (run.state === 'done' && endedAs(run) === undefined /* RULED 25 Dec 2026 (R3): a run that reached a limit, or was cut short, is not a finished one */) ? <Check size={18} className="ap-log__done" /> : <Square size={18} className="ap-log__done" />}
      {/* 95 §4.4 item 6: one line that says how long, present while it runs and past when done */}
      <span>{withRoll(label, clock.worked)}</span>{/* DSNB8 B1 (Bencho rolling-counter, the panel's own digit roll): the clock's digits roll, the words stay the catalogue's */}
      <ChevronRight size={16} className="ap-log__chev" />
    </button>
  )
  const recentList = (live || leaving) && !open && recentWere.current.length > 0 && (
    <ul ref={holdRecent} className="ap-log__list ap-recent" aria-label={tr("bt.steps")} data-testid="recent-steps" data-helpers="" data-leaving={!live || undefined}>
      {recentWere.current}
    </ul>
  )
  return (
    <div ref={rootRef} className="ap-log" data-open={open || undefined} data-multi={profiles.size > 1 || undefined} data-waiting={waiting || undefined} data-live={(live && !waiting) || undefined} data-ended={(!live && sawLive.current) || undefined} data-folded={folded || undefined} data-writing={writing || undefined} data-leaving={(!live && leaving) || undefined}>
      {/* 21 Dec 2026: the line that holds everything it did comes first (a press unfolds every step), what needs to be seen stands under it, and what it does now is the last line, right over the box */}
      {/* REVIEW H12: while it works and has done nothing yet, there is no "0 steps" line (its live line says what it does); a wait for the person keeps its "Waiting for you" */}
      {!(live && !waiting && stepCount === 0) && toggle}
      {/* 22 Dec 2026 (the drawing): under the line of what it did, the page it works on, in its picture (the one the page chip takes); not once it waits for the person or ends */}
      {live && !waiting && workPics.length > 0 && <div className="ap-log__pics" data-count={workPics.length} data-testid="work-pictures">{workPics.map(p => <img key={p.tabId} className="ap-log__pic" src={p.image} alt="" draggable={false} data-testid="work-picture" />)}</div>}
      {/* UX audit (22 Dec 2026): 14.11's live page card had these one press away; they are quiet links under the page's picture now (the page chip's sheet keeps them too) */}
      {live && !waiting && workPics.length > 0 && <PageLinks tabId={workPics[workPics.length - 1]!.tabId} />}
      {/* UX audit: 14.11 kept the last three steps in view; the line says the last one, the two before it stand under it, quiet */}
      {live && !waiting && !open && earlier.length > 0 && <ul className="ap-log__earlier" data-testid="earlier-steps">{earlier.map((w, i) => <li key={i}><Check size={14} aria-hidden="true" /><span>{w}</span></li>)}</ul>}
      {open && checklist && <div className="ap-log__checklist">{checklist}</div>}
      {open && !live && interim && <p className="ap-muted ap-log__interim" data-testid="interim-note" dir="auto">{interim}</p>}
      {open && (
        <ul className="ap-log__list" aria-label={tr("bt.steps")} data-opening={opening || undefined}>
          {tail.hidden > 0 && <li><button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={tail.showEarlier}>{trRich("pn.run.WorkLog.showEarlierActivity", { hidden: tail.hidden })}</button></li>}
          {helperUI?.all.filter(h => !rows.some(r => r.helper?.id === h.workerId)).map(h => helperUI.head(h.workerId))}
          {withHelperHeads(rows, helperUI ? h => helperUI.head(h.id) ?? undefined : undefined)}
        </ul>
      )}
      {/* something was held that the person can still let through: in view. What was only checked and cleared is inside the line */}
      {(open || built.protection.effect > 0) && protectionLine}
      {open && more && <div className="ap-log__more">{more}</div>}
      {alerts.length > 0 && (
        <ul className="ap-log__list ap-log__alerts" data-testid="log-alerts">
          {alerts.map(r => <Fragment2 key={r.key} count={r.count}>{r.node}</Fragment2>)}
        </ul>
      )}
      {(live || leaving) && (
        <div className="ap-fold" data-folded={folded || (!live && leaving) || undefined}>
          <div className="ap-fold__in">
            {helperUI?.tip}
            {slot}
            {recentList}
            {liveGroup}
          </div>
        </div>
      )}
    </div>
  )
}

/** DSNB9: how many of the latest steps stay in view under the status row while a run works; how long after its last event a run still says what it does while its words stream. */
/** DSNB10 2: with helpers on the list, the lead's own latest steps that stay in view above the helpers' rows. */
export const LEAD_RECENT_WITH_HELPERS = 2
export const NOW_WHILE_WORDS_MS = 3000
/** How long a hosted run may be silent before the live line says its agent is still working. */
export const HOSTED_QUIET_MS = 8000
/** R2-STALL: after this long without a word from a hosted agent the live line says it has not answered yet (its service may be busy); after HOSTED_ASK_MS it offers the choice. */
export const HOSTED_SLOW_MS = 20000
export const HOSTED_ASK_MS = 60000
/** The engine's own "the agent has been silent" notice (core: acp/host.ts watchSilence) is not a word from the agent: it never restarts the quiet clock. */
const isSlowNotice = (t: TimelineItem): boolean => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'acp.slow'
/** Milliseconds since the run's last event (its start when it has none); re-evaluated every second while the run is live. */
function useQuietMs(run: RunView): number {
  const [, tick] = useState(0)
  useEffect(() => { const id = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(id) }, [])
  let last = run.startedAt
  for (let i = run.timeline.length - 1; i >= 0; i--) { const t = run.timeline[i]!; if (isSlowNotice(t)) continue; last = t.at; break }
  return Math.max(0, Date.now() - last)
}
/** Did the agent say its service refused the request and it is waiting to try again (the engine's notice carries why: 'busy')? */
function agentSaysBusy(run: RunView): boolean {
  for (let i = run.timeline.length - 1; i >= 0; i--) { const t = run.timeline[i]!; if (isSlowNotice(t) && t.kind === 'event' && t.event.type === 'notice') return t.event.values?.why === 'busy' }
  return false
}

const READING = new Set<StepEvent['kind']>(['read', 'snapshot', 'grep', 'screenshot', 'diff', 'wait'])

/** The name of the OS check, inside a sentence, from the shell's fixed code (the same words the step line uses). */
const VERIFIER_WORDS = { windows: 'say.verifier.windows', mac: 'say.verifier.mac', system: 'say.verifier.system_mid' } as const
/**
 * VAULT1 (C): while a saved-login fill waits for the OS check (Windows Hello ...), the core's info notice `notice.vault_verify` {state: start} is the newest of its kind; its {state: end} follows when the wait is over.
 * The live line says so in the person's language; there is no row for it in the work log or Activity (the wait is told here, once, and gone when it ends).
 */
export function waitingForOsCheck(run: Pick<RunView, 'timeline'>): string {
  for (let i = run.timeline.length - 1, seen = 0; i >= 0 && seen < 60; i--, seen++) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'notice' || t.event.tpl !== 'notice.vault_verify') continue
    if (t.event.values?.state !== 'start') return ''
    const code = String(t.event.values.verifier ?? '')
    return tr("pn.run.WorkLog.waitingForOsCheck", { verifier: tr(code === 'mac' ? VERIFIER_WORDS.mac : code === 'system' ? VERIFIER_WORDS.system : VERIFIER_WORDS.windows) })
  }
  return ''
}

/** The words of the check that is running now (the newest opened case that has no decision yet): the same sentences as the check's own row. */
function checkingWords(run: Pick<RunView, 'timeline'>): string {
  const decided = new Set<string>()
  for (const t of run.timeline) if (t.kind === 'event' && t.event.type === 'quarantine.decided') decided.add(t.event.summary.caseId)
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'quarantine.opened' || decided.has(t.event.caseId)) continue
    const e = t.event
    return e.leased === true && e.triggers.includes('request_mismatch') ? qn('live.leased') : e.triggers.includes('unknown_action') ? qn('live.unknown') : qn('live.default')
  }
  return qn('live.default')
}

/** The one live line (frost-preview .at-live): the lights in the 16px icon column and what Acira is doing now, shimmering. */
function LiveLine({ run, narration, onText, now }: { run: RunView; narration?: string; /** the sentence now shown (after the dwell) */ onText?: (text: string) => void; /** DSNB9: shown while the words of a sentence stream above (the sentence comes from the last step) */ now?: boolean }) {
  const last = [...run.timeline].reverse().find(t => t.kind === 'step')
  const lastStep = last && last.kind === 'step' ? last.step : undefined
  const reading = !!lastStep && READING.has(lastStep.kind)
  // DSNB10 3: a sentence that carries an address says its plain site name instead (never a port, never a full address in the head)
  const said = narration ? withPlainSites(narration.replace(/[*_`#>]/g, '')).split(/(?<=[.!?])\s/)[0]?.replace(/[.!?]$/, '').trim().slice(0, 90) : undefined
  // ERR-2: while the model service is being retried the line says so (not a silent wait): "Trying again… 2 of 3"
  const tail = run.timeline[run.timeline.length - 1]
  const retry = tail && tail.kind === 'event' && tail.event.type === 'notice' && tail.event.tpl === 'notice.provider_retry' ? tail.event.values : undefined
  const retryText = retry ? tr("pn.run.WorkLog.tryingAgainOf", { value: Number(retry.attempt) || 1, value2: Number(retry.max) || 3 }) : undefined
  // THR-1: "Thinking" until the first word or step; "Starting" is never a label
  // R101 RA-4: a coding agent (Codex, Claude Code ...) thinks for 10-70 s between its calls and Acira sees nothing of that: after 8 s with no event the line says plainly that THAT agent is still working
  const hosted = useApp(s => (usesCodingAgent(s, run.chatId) && s.codingAgent ? s.codingAgent.name : ''))
  const quiet = useQuietMs(run)
  // R101 LAND9b: Acira's OWN loop on a provider (the ChatGPT plan ...) can be throttled the same way (HTTP 429 / "at capacity" with a server-named wait): while the run waits to retry, the line says the service is busy (with the AI's name) and, after 60 s, the same row offers Keep waiting / Stop / Choose another AI
  const ownAi = useApp(s => { if (usesCodingAgent(s, run.chatId)) return ''; const p = selectedProvider(s, run.chatId); return p ? (p.subscription?.name ?? providerName(p.kind, p.label)) : '' })
  const ownBusy = !hosted && !!retry && (retry.code === 'rate_limited' || retry.code === 'provider_unavailable')
  // R2-STALL: 20 s of silence: "hasn't answered yet (its service may be busy)"; 60 s: Keep waiting / Stop / Choose another AI, in the thread
  const [snoozedUntil, setSnoozedUntil] = useState(0)
  const slow = hosted && quiet >= HOSTED_SLOW_MS
  const hostedText = slow ? tr(agentSaysBusy(run) ? 'run.live.busy' : 'run.live.slow', { agent: hosted }) : hosted && quiet >= HOSTED_QUIET_MS ? tr('run.live.still', { agent: hosted }) : ''
  const ownBusyText = ownBusy ? tr('run.live.busy', { agent: ownAi || tr("pn.run.WorkLog.yourAi") }) : ''
  const verifyText = waitingForOsCheck(run) // VAULT1 (C): the person is waited for (the OS prompt is up): the one thing to do now
  const checkText = run.state === 'quarantined' ? checkingWords(run) : '' // RULED 14 Dec 2026: while a check of an action runs, the one live line says so (the folded timeline does not)
  const target = checkText || verifyText || ownBusyText || retryText || hostedText || said || (lastStep ? nowText(lastStep) : tr("nt.boxThinking"))
  // DSNB1 (DSN2 2.5): an ordinary sentence stays at least 0.9 s (a step that lasts 200 ms is never flashed); what the person must act on or wait for (a check running, the OS prompt, a retry, a slow agent) shows at once
  const urgent = !!(checkText || verifyText || ownBusyText || retryText || hostedText)
  const text = useDwell(target, urgent ? 0 : LIVE_DWELL_MS) ?? target
  useEffect(() => { onText?.(text) }, [text, onText])
  const ask = (hosted || ownBusy) && quiet >= HOSTED_ASK_MS && Date.now() >= snoozedUntil
  // STOP HIDDEN (C10): "Choose another AI" opens the AI list in the box; nothing is stopped (a pick applies from the next message, and Stop stays beside the list)
  const another = (): void => { openComposerSheet('ai') }
  return (
    <>
      <div className="ap-live" data-testid="live-line" title={lastStep && text === nowText(lastStep) ? nowText(lastStep, true) : text} data-wrap={slow || ownBusy ? '' : undefined} data-now={now || undefined}>
        <AgentLights state={reading ? 'reading' : 'working'} size={16} />
        <RollText className="ap-live__text" text={text} />
      </div>
      {ask && (
        <div className="ap-live__ask" data-testid="slow-agent-actions">
          <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" data-testid="slow-keep" onClick={() => setSnoozedUntil(Date.now() + HOSTED_ASK_MS)}>{tr('run.slow.keep')}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" data-testid="slow-stop" onClick={() => void stopChat(run.chatId)}>{tr('app.stop')}</button>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" data-testid="slow-another" onClick={another}>{tr('mm.another')}</button>
        </div>
      )}
    </>
  )
}

/** A present-tense line from the last step's fixed facts ("Clicked 'Go'" -> "Working on ‘Go’"); never model text. */
export function nowText(s: StepEvent, fullName = false): string {
  const max = fullName ? 200 : SITE_NAME_MAX
  // the control the step acted on: its own name (the page's label, fixed by the core) or the quoted target of its fixed summary; never longer than the line takes
  const named = stripInvisible(s.target?.name ?? '').replace(/\s+/g, ' ').trim()
  const label = (named ? shortenMiddle(named, 48) : undefined) ?? /['‘“"]([^'’”"]{1,48})['’”"]/.exec(stripInvisible(s.summary))?.[1]
  // 14.11 live-line-safe: a label is the page's own words. One that looks like an address or holds one is never shown: it may name a site the step is not going to
  const target = label && !holdsAddress(named) && !holdsAddress(label) ? label : undefined
  // DSNB10 3: a verb and the PLAIN site name (no scheme, "www.", port or path); a long name is shortened in the middle (the tooltip keeps all of it)
  const site = plainSiteName(s.origin, max)
  // 14.11 run-outcome (founder: "I didn't understand what it was trying to do"): a navigation names where it GOES (the step's destination), not the page it leaves; a new tab is opening too
  if (s.kind === 'navigate' || s.kind === 'tab_open') { const to = plainSiteName(s.dest, max) || site; return to ? tr("pn.run.WorkLog.openingSite", { site: to }) : tr("pn.run.WorkLog.openingThePage") }
  if (s.tool === 'search') return tr('pn.run.WorkLog.searchingWeb')
  if (READING.has(s.kind) || s.tool === 'extract' || s.tool === 'read') return site ? tr("pn.run.WorkLog.readingSite", { site }) : tr("pn.run.WorkLog.readingThePage")
  // a link it opens ("Opening ‘Harbour authority approves …’") and a field it writes in ("Typing into ‘Reply’"), not "Working on"
  if (s.kind === 'click' && s.target?.role === 'link' && label) {
    if (target) return tr('pn.run.WorkLog.openingTarget', { target })
    const to = plainSiteName(s.dest, max)
    return to ? tr('pn.run.WorkLog.openingSite', { site: to }) : tr('pn.run.WorkLog.openingThePage')
  }
  if ((s.kind === 'type' || s.kind === 'fill') && target) return tr('pn.run.WorkLog.typingInto', { target })
  if (target) return tr("pn.run.WorkLog.workingOn2", { target: target })
  return site ? tr("pn.run.WorkLog.workingOn", { site: site }) : tr("pn.run.WorkLog.workingLive")
}

/** Renders a row with a "x n" suffix when identical steps were folded. */
/** DSNB9 (the team, 15 Dec 2026): a helper's task is ONE quiet row of its own at the width of the list, its steps under it at the same icon edge (a tag column beside every step cut the words in a narrow panel and left a hole
 *  under the second step). The row is drawn above the first SHOWN step of each run of one helper's steps, whatever slice of the list is shown (the last three, the whole list, a batch); a lead's own step ends the run,
 *  a quiet line that belongs to a step (an answered question) or a notice does not. The label is what the helper does when the data has it, else "Helper n". */
export function withHelperHeads(list: Row[], rich?: (helper: { id: string; label: string }) => ReactNode): ReactNode[] {
  const out: ReactNode[] = []
  let last: string | undefined
  const seen = new Set<string>()
  for (const r of list) {
    if (r.helper) {
      if (r.helper.id !== last) {
        // DSNB10 2: while the run works the FIRST row of a helper is its full row (state, time, Stop); where its steps start again later it is the quiet label
        const full = !seen.has(r.helper.id) && rich ? rich(r.helper) : undefined
        seen.add(r.helper.id)
        out.push(full ?? <li key={`${r.key}:helper`} className="ap-step__helperhead" data-testid="step-worker" data-worker={r.helper.id}>{r.helper.label}</li>)
      }
      last = r.helper.id
    } else if (r.lead) last = undefined
    out.push(<Fragment2 key={r.key} count={r.count}>{r.node}</Fragment2>)
  }
  return out
}

function Fragment2({ children, count }: { children: ReactNode; count: number }) {
  if (count <= 1) return <>{children}</>
  // 90 §3: "Searched the page (6×)" on the same line
  if (isValidElement<{ children?: ReactNode }>(children) && children.type === 'li') return cloneElement(children, {}, ...Children.toArray(children.props.children), <span key="times" className="ap-step__times tnum" aria-label={tr("pn.units.times", { count })}> ({count}×)</span>)
  return <>{children}<li className="ap-step__count" aria-label={tr("pn.units.times", { count })}>x {count}</li></>
}

/** UX audit (22 Dec 2026): Watch beside / Chat only, Watch and Keep as tab, one press each, as quiet links under the page's picture (14.11's live page card). */
function PageLinks({ tabId }: { tabId: string }) {
  const split = useApp(s => s.split === true)
  const [kept, setKept] = useState(false)
  if (!tabId) return null
  return (
    <p className="ap-log__links" data-testid="page-links">
      <button type="button" className="au-link" onClick={() => void (split ? chatOnly() : watchBeside(tabId))}>{split ? tr("pn.pages.LivePageCard.chatOnly") : tr("pn.pages.LivePageCard.watchBeside")}</button>
      <button type="button" className="au-link" onClick={() => void switchToPage(tabId)}>{tr('pn.pages.clarity.goToPage')}</button>
      <button type="button" className="au-link" disabled={kept} onClick={() => void keepAsTab(tabId).then(r => { if (r && r.ok) setKept(true) })}>{kept ? tr("pn.pages.LivePageCard.keptAsATab") : tr("tabmenu.agentKeep")}</button>
    </p>
  )
}
