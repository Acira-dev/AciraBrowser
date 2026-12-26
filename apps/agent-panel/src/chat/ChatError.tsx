// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/app/screens/sidepanel/index/ChatError.tsx @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: Retry / Change model, no external docs links,
// error text arrives already redacted by main (keys never reach the panel).
// Audit 99 ERR-2..5: every failure is its own plain-language card with ONE action that works. The category (unreachable, service error,
// rate limit, key, too long) survives the automatic retries; no error code or developer text is ever printed; what was and was not
// changed is said only when the ledger can back it.
import { BoxCard } from '../approvals/boxMove'
import { Key, TextButton } from '../../../../src/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { AckSheet } from '../features/model/AckSheet'
import { agentNameOf } from '../features/model/CodingAgents'
import { ModelChip } from '../features/model/ModelChip'
import { plainModelName } from '../features/model/modelChoice'
import { currentLocale, sayText, tr } from '../ui/tr'
import { newChat, openSettings, useApp } from '../state/app'
import { runsOfChat, runsStore, type RunView } from '../state/runs'
import { useStore } from '../state/store'
import { readGuardLink, useGuardAway } from '../state/guardLink'
import { ledgerOf, sentCount, sentSentence } from '../run/endState'
import { verbOf } from '../run/labels'
import { NOTICE_TEXT } from '../run/WorkLog'
import { runErrorText, SIGN_IN_SENTENCE } from './runReason'
import { SignInRefusedCard, TasksGoneCard } from '../features/account/TaskGateCards'
import { BusyTasksCard } from './BusyTasksCard'

export type ErrorKind = 'unreachable' | 'server' | 'rate_limit' | 'key' | 'context' | 'signin' | 'plan' | 'no_model' | 'busy' | 'chat_busy' | 'timeout' | 'filtered' | 'agent_ack' | 'tasks_none_left' | 'tasks_signin' | 'other'
export type ErrorActionId = 'retry' | 'resume' | 'change_model' | 'new_chat' | 'replace_key' | 'sign_in' | 'connect' | 'wait' | 'review_agent' | 'see_plans'
export interface ErrorAction { id: ErrorActionId; label: string; primary?: boolean; /** 'wait': seconds before it is offered */ seconds?: number }

export interface ChatErrorView {
  title: string
  text: string
  canRetry: boolean
  modelProblem: boolean
  /** Label of the settings button (default "Change model"). */
  fix?: string
  kind: ErrorKind
  /** The buttons, first one is the main one. */
  actions: ErrorAction[]
  /** `agent_ack`: the coding agent that needs the person's OK first (its confirm opens from the "Review" button). */
  agentId?: string
  /** FLOW2: the card is the generic "Something went wrong" (no rule matched): the places that choose it log one content-free line (logGenericCard). */
  generic?: true
}

interface Envelope { code?: string; message?: string; statusCode?: number; retryAfterSeconds?: number }

/** The provider's plain sentence inside a chat-error envelope ({"error":{"message":...}}), else the text itself; plus the envelope's own facts. */
function unwrap(message: string): { inner: string; env: Envelope } {
  try {
    const j = JSON.parse(message) as { error?: Envelope }
    if (j?.error && typeof j.error === 'object') return { inner: typeof j.error.message === 'string' && j.error.message ? j.error.message : message, env: j.error }
  } catch { /* plain text */ }
  return { inner: message, env: {} }
}

const RETRY: ErrorAction = { id: 'retry', label: tr("error.tryAgain"), primary: true }
const CHANGE: ErrorAction = { id: 'change_model', label: tr("pn.chat.ChatError.changeModel") }

/** FLOW1: the typed reason of a refused task start (`guard_none_left`, ...: core guard/task-lifecycle.ts GuardTaskRefused.code), carried in front of the sentence (core compose.ts `send`, kept by ipc/client.ts); undefined when the message names none. */
export function guardReasonOf(message: string): string | undefined {
  return /^\s*(?:Error invoking remote method '[^']*':\s*)?(?:Error:\s*)?guard_([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\s*:/.exec(message)?.[1]
}

/** FLOW1: the card of each refused start, by reason: limit reached, signed out, computer removed, computer limit, unverifiable answer, server unreachable (also "not ready"), too many running. `sentence` only feeds the limit card while the meter is unknown. */
export function startRefusalView(reason: string | undefined, sentence?: string): ChatErrorView | undefined {
  switch (reason) {
    case 'none_left': return { kind: 'tasks_none_left', title: '', text: (sentence ?? '').replace(/^guard_[a-z0-9_]+:\s*/i, '').replace(/\s+/g, ' ').slice(0, 200), canRetry: false, modelProblem: false, actions: [] }
    case 'second_step_required': // INS8 (I-M2): the app has signed out; the sign-in step shows
    case 'signin_required': return { kind: 'tasks_signin', title: '', text: '', canRetry: false, modelProblem: false, actions: [] }
    case 'device_revoked': return { kind: 'other', title: tr("pn.guard.start.revokedTitle"), text: tr("pn.guard.start.revokedText"), canRetry: false, modelProblem: false, actions: [] }
    case 'device_limit': return { kind: 'other', title: tr("pn.guard.start.deviceLimitTitle"), text: tr("pn.guard.start.deviceLimitText"), canRetry: false, modelProblem: false, actions: [{ id: 'see_plans', label: tr("pn.gate.seePlans"), primary: true }] }
    case 'bad_permit': return { kind: 'other', title: tr("pn.guard.start.badPermitTitle"), text: tr("pn.guard.start.badPermitText"), canRetry: false, modelProblem: false, actions: [] }
    case 'no_server': return { kind: 'other', title: tr("pn.guard.start.noServerTitle"), text: tr("pn.guard.start.noServerText"), canRetry: false, modelProblem: false, actions: [] }
    case 'network_busy': return { kind: 'busy', title: tr("pn.guard.start.busyTitle"), text: tr("pn.guard.start.busyText"), canRetry: true, modelProblem: false, actions: [RETRY] } // 24 Dec 2026: a NEW computer whose registration the network's budget slowed down; the server is up
    case 'away_limit': case 'unavailable': return { kind: 'unreachable', title: tr("pn.chat.ChatError.awayStartTitle"), text: tr("pn.chat.ChatError.awayStartText"), canRetry: true, modelProblem: false, actions: [RETRY] }
    case 'too_many_running': return { kind: 'busy', title: tr("pn.busy.tooManyTitle") /* ORPHAN1: the plan decides how many (a Free plan allows one): no number */, text: tr("pn.chat.ChatError.stopOneOfThemOr"), canRetry: true, modelProblem: false, actions: [RETRY] }
    default: return undefined
  }
}

/** The core's own refusals (agent-core providers/failure-decisions.ts) that are NOT about the content: each names what to do next, and the main button is the one that can work (a refused thinking level or a model
 *  the account cannot use is never cured by Try again). Recognised by the sentence's own words BEFORE the loose word tests below, which read "refused" as a content refusal. */
function knownRefusal(inner: string): ChatErrorView | undefined {
  const at = (title: string, text: string, actions: ErrorAction[], kind: ErrorKind = 'other'): ChatErrorView => ({ kind, title, text, canRetry: actions.some(a => a.id === 'retry'), modelProblem: true, actions })
  const change: ErrorAction = { ...CHANGE, primary: true }
  const newChat: ErrorAction = { id: 'new_chat', label: tr("agent.chats.newChat"), primary: true }
  // FLOW1: the refusal of a task START is chosen by its typed reason (guardReasonOf, carried through the IPC in front of the sentence); the sentences below are only the fallback for a core that names no reason.
  const byCode = startRefusalView(guardReasonOf(inner))
  if (byCode) return byCode
  // FIX14: a task that could not START because Acira's own safety server cannot be reached (core: guard/task-lifecycle.ts, away_limit). It is not the AI's problem, so no "Change model": the one honest way forward is Try again
  // (the connection comes back by itself). The sentence is true for a person who never started a task and for one whose few offline starts are used up: it only says the task did not start.
  if (/safety server is busy on your network/i.test(inner)) return startRefusalView('network_busy') // 24 Dec 2026
  if (/safety server (can.?t be reached|isn.?t ready)/i.test(inner)) return startRefusalView('away_limit')
  // The decision server's own refusals of a task START (core: guard/task-lifecycle.ts), each with its own card, none the generic one: the month's tasks are used up (the limit card, in place, and the meter refreshed), and this computer
  // is no longer linked to the account. (Too many tasks at once and the server being away are read below / above.) Nothing started in either case.
  if (/used all your (?:tasks|credits) for this month/i.test(inner)) return startRefusalView('none_left', inner)
  if (/this computer is no longer linked to your account/i.test(inner)) return startRefusalView('device_revoked')
  if (/allows fewer linked computers/i.test(inner)) return startRefusalView('device_limit')
  if (/could not verify the permit for this task/i.test(inner)) return startRefusalView('bad_permit')
  if (/^sign in to use (?:your ai|acira.s agent)/i.test(inner.trim())) return startRefusalView('signin_required')
  if (/has no safety server to check tasks with/i.test(inner)) return startRefusalView('no_server')
  if (/refused the earlier reasoning steps/i.test(inner)) return at(tr("pn.chat.ChatError.refusedThisChatTitle"), tr("pn.chat.ChatError.refusedThisChatText"), [newChat, CHANGE])
  if (/does not accept the thinking level/i.test(inner)) return at(tr("pn.chat.ChatError.thinkingLevelTitle"), tr("pn.chat.ChatError.thinkingLevelText"), [change])
  if (/refused a picture because it is too large/i.test(inner)) return at(tr("pn.chat.ChatError.pictureTooLargeTitle"), tr("pn.chat.ChatError.pictureTooLargeText"), [RETRY, CHANGE])
  if (/did not accept the request|needs the messages to alternate|could not read the tool descriptions/i.test(inner)) return at(tr("pn.chat.ChatError.requestNotAcceptedTitle"), tr("pn.chat.ChatError.tryAgainOrSwitch"), [RETRY, CHANGE])
  if (/refused the length of reply/i.test(inner)) return at(tr("pn.chat.ChatError.replyLengthTitle"), tr("pn.chat.ChatError.replyLengthText"), [RETRY, CHANGE])
  if (/could not read a picture it was sent/i.test(inner)) return at(tr("pn.chat.ChatError.pictureUnreadableTitle"), tr("pn.chat.ChatError.pictureUnreadableText"), [RETRY, CHANGE])
  if (/cannot take pictures inside tool results/i.test(inner)) return at(tr("pn.chat.ChatError.noPicturesTitle"), tr("pn.chat.ChatError.noPicturesText"), [change])
  if (/model is not available from the provider|account cannot use this model|\bmodel\b[^.]{0,80}(?:does not exist|do not have access|not found|is not supported|has been deprecated)|model_not_found|no such model|unknown model/i.test(inner)) return at(tr("pn.chat.ChatError.modelNotAvailableTitle"), tr("pn.chat.ChatError.modelNotAvailableText"), [change])
  if (/account settings rule out every endpoint/i.test(inner)) return at(tr("pn.chat.ChatError.blockedByAccountTitle"), tr("pn.chat.ChatError.blockedByAccountText"), [change])
  if (/security certificate could not be verified/i.test(inner)) return at(tr("pn.chat.ChatError.certNotTrustedTitle"), tr("pn.chat.ChatError.certNotTrustedText"), [change], 'unreachable')
  if (/security service in front of the model provider/i.test(inner)) return at(tr("pn.chat.ChatError.blockedOnWayTitle"), tr("pn.chat.ChatError.blockedOnWayText"), [change], 'unreachable')
  if (/^the model request failed\.?$/i.test(inner.trim())) return at(tr("update.causeOther"), tr("pn.chat.ChatError.requestFailedText"), [RETRY, CHANGE])
  return undefined
}

/** "3 hours 12 minutes" in the person's language: the units come from the language's own number formatting (Intl), never from the provider's English abbreviations. */
export function waitWords(seconds: number): string {
  const total = Math.max(60, Math.round(seconds / 60) * 60)
  const days = Math.floor(total / 86400), hours = Math.floor((total % 86400) / 3600), minutes = Math.floor((total % 3600) / 60)
  const unit = (n: number, u: 'day' | 'hour' | 'minute'): string => { try { return new Intl.NumberFormat(currentLocale(), { style: 'unit', unit: u, unitDisplay: 'long' }).format(n) } catch { return `${n} ${u}` } }
  return [days ? unit(days, 'day') : '', hours ? unit(hours, 'hour') : '', minutes && days === 0 ? unit(minutes, 'minute') : ''].filter(Boolean).join(' ')
}
/** The wait a plan limit names, in seconds: the envelope's own number, else "resets in 3 hr 12 min" read out of the sentence. */
function resetSeconds(inner: string, env: Envelope): number | undefined {
  if (typeof env.retryAfterSeconds === 'number' && env.retryAfterSeconds > 0) return env.retryAfterSeconds
  const clause = /resets? in (?:about )?([^.]{1,40})/i.exec(inner)?.[1]
  if (!clause) return undefined
  let seconds = 0
  for (const m of clause.matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) {
    const n = Number(m[1]), u = m[2]!.toLowerCase()
    seconds += n * (u.startsWith('d') ? 86400 : u.startsWith('h') ? 3600 : u.startsWith('m') ? 60 : 1)
  }
  return seconds > 0 ? seconds : undefined
}

/** Build 36 (d): the core refused a message because a task is still working in this chat (`acp_busy`). */
export const isChatBusy = (message: string): boolean => /(?:^|\W)acp_busy:/i.test(message)

export function describeError(message: string, providerName?: string): ChatErrorView {
  const { inner, env } = unwrap(message)
  const m = `${message} ${env.code ?? ''}`.toLowerCase()
  const who = providerName ?? 'the model'
  // (the service's status number is not read out to a person: the sentence says what happened)
  // R101 UI-13: a coding agent with limited isolation that the person has not confirmed (the core's `acp_needs_ack: <agent>: ...`). Never the engine's long sentence: two plain lines and a button that opens the confirm.
  // (a core that still answers with the older `acp_not_ready: Limited isolation. Codex's own ...` is read the same way: the agent is named in the first words of its note)
  // a task an outside agent wrote is never sent again as the person's own words (chat/transport.ts): retrying can only fail the same way, so the card offers nothing but the way forward in its words
  if (/^outside_agent$/.test(message.trim())) return { kind: 'other', title: tr("pn.chat.ChatError.outsideAgentTitle"), text: tr("pn.chat.ChatError.outsideAgentText"), canRetry: false, modelProblem: false, actions: [] }
  const needsOk = /(?:^|\W)acp_needs_ack:\s*([a-z0-9_-]{1,40}):/i.exec(message)?.[1]?.toLowerCase() ?? (/(?:^|\W)acp_not_ready:\s*(?:Limited isolation\.\s*(Codex|Gemini|opencode|Hermes)|(Not checked on this version))/i.exec(message)?.slice(1).find(Boolean)?.replace(/^not checked.*$/i, 'claude').toLowerCase())
  if (needsOk) { const name = agentNameOf(needsOk); return { kind: 'agent_ack', title: tr('acp.ack.title', { name }), text: tr('acp.ack.text', { name }), canRetry: false, modelProblem: false, agentId: needsOk, actions: [{ id: 'review_agent', label: tr('acp.ack.action'), primary: true }] } }
  // build 36 (d): this chat refused a second worker (the core's `acp_busy: ...`, with or without Electron's "Error invoking remote method" in front): a calm card in plain words, before any of the loose
  // word tests below. No "Try again" (the words are back in the box, chat/useAgentChat.ts) and no "Change model" (nothing is wrong with the model).
  if (isChatBusy(message)) return { kind: 'chat_busy', title: tr("pn.chat.ChatError.chatBusyTitle"), text: tr("pn.chat.ChatError.chatBusyText"), canRetry: false, modelProblem: false, actions: [] }
  // R101 final (QA P1 #3): the core's own words for a run that stopped unfinished say "Press Resume": the card's main button is Resume, never "Try again" under a sentence that names another button
  if (/press resume to let it continue/i.test(inner)) return { kind: 'other', title: tr("pn.chat.ChatError.aciraDidnTFinish"), text: currentLocale() === 'en' ? inner.replace(/\s+/g, ' ').slice(0, 300) : tr("pn.chat.ChatError.theAiStoppedBeforeThe", { run: '' }).replace(/\s{2,}/g, ' '), canRetry: true, modelProblem: false, actions: [{ id: 'resume', label: tr("dl.resume"), primary: true }, CHANGE] }
  const refusal = knownRefusal(inner)
  if (refusal) return refusal
  // I1: an AI subscription (ChatGPT / Claude / Copilot / Google ...) says exactly what to do: sign in again, or wait / switch when the plan's limit is reached
  // (FIX17: also the core's "Sign in to ChatGPT (Codex) again in Settings > Model." for a model that cannot be built; the sentence is shown as the core says it, without a leading `code:`)
  if (SIGN_IN_SENTENCE.test(inner)) return { kind: 'signin', title: tr("pn.chat.ChatError.signInAgain"), text: inner.replace(/\s+/g, ' ').replace(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+:\s*/, '').slice(0, 300), canRetry: false, modelProblem: true, fix: tr("pn.chat.ChatError.signInAgain"), actions: [{ id: 'sign_in', label: tr("pn.chat.ChatError.signInAgain"), primary: true }] }
  if (/plan does not include this model/i.test(inner)) return { kind: 'other', title: tr("pn.chat.ChatError.modelNotAvailableTitle"), text: tr("pn.chat.ChatError.modelNotAvailableText"), canRetry: false, modelProblem: true, actions: [{ ...CHANGE, primary: true }] }
  if (/plan(?:'|’)s (?:usage )?limit is reached/i.test(inner)) { const wait = resetSeconds(inner, env); return { kind: 'plan', title: tr("pn.chat.ChatError.yourPlanSLimitIs"), text: wait ? tr("pn.chat.ChatError.planWaitTime", { time: waitWords(wait) }) : tr("pn.chat.ChatError.planWait"), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] } }
  if (/no_model|no model|connect a model/.test(m)) return { kind: 'no_model', title: tr("pn.chat.ChatError.connectAModelFirst"), text: tr("pn.chat.ChatError.addAnAiInSettings"), canRetry: false, modelProblem: true, fix: tr("pn.chat.ChatError.connectAModel"), actions: [{ id: 'connect', label: tr("pn.chat.ChatError.connectAModel"), primary: true }] }
  if (/too_many_runs|too many/.test(m)) return { kind: 'busy', title: tr("pn.busy.tooManyTitle") /* MULTI1: the cap is a number that can change: no number in the title */, text: tr("pn.chat.ChatError.stopOneOfThemOr"), canRetry: true, modelProblem: false, actions: [RETRY] }
  // 19 Nov (founder): an account that has used up its limit or credit must never read as a bad key, even when the provider's
  // sentence also mentions "API key" or comes back as 403. Checked before the key test.
  if (/insufficient_quota|usage[_ ]limit|exceeded your current quota|quota exceeded|billing|credit balance|out of credits|no credits|plan limit|limit (?:has been |is )?reached/.test(m)) return { kind: 'plan', title: tr("pn.chat.ChatError.usageLimitReached"), text: tr("pn.chat.ChatError.saysThisAccountHasUsed", { who: who === 'the model' ? tr("pn.chat.ChatError.theModelService") : who }), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  if (/\b401\b|\b403\b|unauthori|authentic|invalid.*key|api key|x-api-key|auth_failed/.test(m)) return { kind: 'key', title: tr("pn.chat.ChatError.theKeyWasNotAccepted"), text: tr("pn.chat.ChatError.rejectedTheKeyReplaceIt", { who: who }), canRetry: false, modelProblem: true, fix: tr("pn.chat.ChatError.replaceKey"), actions: [{ id: 'replace_key', label: tr("pn.chat.ChatError.replaceKey"), primary: true }] }
  if (/\b429\b|rate.?limit|quota|limiting requests/.test(m)) {
    const seconds = Math.min(300, Math.max(5, Math.round(env.retryAfterSeconds ?? 60)))
    return { kind: 'rate_limit', title: tr("pn.chat.ChatError.rateLimited"), text: tr("pn.chat.ChatError.isLimitingRequestsRightNow", { who: who === 'the model' ? tr("pn.chat.ChatError.theModel") : who }), canRetry: true, modelProblem: true, actions: [{ id: 'wait', label: tr("error.tryAgain"), primary: true, seconds }, CHANGE] }
  }
  if (/context_length|context|too long|max.*tokens/.test(m)) return { kind: 'context', title: tr("pn.chat.ChatError.thisChatGotTooLong"), text: tr("pn.chat.ChatError.startANewChatOr"), canRetry: false, modelProblem: true, actions: [{ id: 'new_chat', label: tr("agent.chats.newChat"), primary: true }, CHANGE] }
  // the connection broke while the answer was coming in (the SDK's own words for a cut stream): its own card, never the SDK's sentence
  if (/failed to process (?:a )?successful response|socket hang up|stream (?:was )?(?:closed|ended|terminated)|premature close|other side closed/.test(m)) return { kind: 'unreachable', title: tr("pn.chat.ChatError.connectionDroppedTitle"), text: tr("pn.chat.ChatError.connectionDroppedText"), canRetry: true, modelProblem: true, actions: [{ ...RETRY, primary: true }, CHANGE] }
  if (/fetch failed|failed to fetch|econn|enotfound|network|unreachable|connection_failed|could not be reached|cannot connect|can.?t connect/.test(m)) return { kind: 'unreachable', title: tr("pn.chat.ChatError.couldnTReach", { who: who }), text: tr("pn.chat.ChatError.checkYourConnection"), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  if (/timeout|timed out|isn.t responding/.test(m)) return { kind: 'timeout', title: tr("pn.chat.ChatError.isntResponding", { who: who === 'the model' ? tr("pn.chat.ChatError.theModel") : who }), text: tr("pn.chat.ChatError.itTookTooLongTo"), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  if (/\b5\d\d\b|internal server|bad gateway|unavailable|overloaded|provider_unavailable|overloaded or down|returned an error|server error/.test(m)) {
    return { kind: 'server', title: tr("pn.chat.ChatError.theModelServiceHadAn"), text: tr("pn.chat.ChatError.hadAProblemOnIts", { who: who === 'the model' ? tr("pn.chat.ChatError.theModelService") : who, status: '' }), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  }
  if (/content_filter|declin|refus|policy|rejected the content/.test(m)) return { kind: 'filtered', title: tr("pn.chat.ChatError.theModelDeclinedThisRequest"), text: tr("pn.chat.ChatError.tryRewordingItOrSwitch"), canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  // a failure that carries a code ("not_found: That chat does not exist.") or a developer sentence ("TypeError: Cannot read properties ...") is never printed: the two a person can meet say what they mean, the rest is the plain card
  const coded = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+):\s*([\s\S]*)$/.exec(inner.trim())
  if (coded?.[1] === 'not_found' && /\bchat\b/i.test(coded[2]!)) return { kind: 'other', title: tr("pn.chat.ChatError.chatGoneTitle"), text: tr("pn.chat.ChatError.chatGoneText"), canRetry: false, modelProblem: false, actions: [{ id: 'new_chat', label: tr("agent.chats.newChat"), primary: true }] }
  if (coded?.[1] === 'read_only') return { kind: 'other', title: tr("pn.chat.ChatError.readOnlyTitle"), text: tr("pn.chat.ChatError.readOnlyText"), canRetry: false, modelProblem: false, actions: [{ id: 'new_chat', label: tr("agent.chats.newChat"), primary: true }] }
  const developerText = !!coded || /\b\w*Error\b\s*:|Cannot read propert|undefined is not|is not a function|is not defined|\[object |\bERR_[A-Z_]+|`|\b\w+\[\d+\]|\bmust be (?:a|an|one of)\b/.test(inner)
  // the engine's stock sentence promises "nothing was changed beyond the activity list": the card says what was changed itself, from the ledger
  const plain = inner.replace(/\s+/g, ' ').replace(/ ?Nothing was changed beyond what the activity list shows\./, '').trim()
  return { kind: 'other', title: tr("update.causeOther"), text: plain && !developerText && plain.length <= 240 && !/\b[A-Z]{3,}_[A-Z_]{3,}\b|\bat \S+:\d+\b/.test(plain) ? plain : tr("pn.chat.ChatError.aciraHitAProblemIt"), canRetry: true, modelProblem: false, actions: [RETRY, CHANGE], generic: true }
}

const loggedRuns = new Set<string>()
/** FLOW2: ONE content-free line when the generic card is chosen, so a tester's next run names the cause: tag `generic-card`, the error's code (or none), its name, and the path (start = the send was refused, stream = the stream ended in error, run = the run's own error). Never the text, a token or an address. */
export function logGenericCard(path: 'start' | 'stream' | 'run', error?: unknown): void {
  const e = error as { code?: unknown; name?: unknown } | null | undefined
  const code = typeof e?.code === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(e.code) ? e.code : 'none'
  const name = typeof e?.name === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(e.name) ? e.name : 'none'
  try { console.warn(`generic-card path=${path} code=${code} name=${name}`) } catch { /* no console */ }
}

// (runErrorText / sentenceOnce / needsSignIn live in ./runReason, a leaf the chat transport also reads; re-exported here for the callers that import them from this card)
export { needsSignIn, runErrorText, sentenceOnce } from './runReason'

/** Two sentences read as two: the core's own reason sometimes comes without its full stop ("Acira could not open that page"), and the next sentence then ran on ("... page Nothing on any page was changed."). */
export const andThen = (first: string, second: string): string => {
  const a = first.trim()
  return `${a && !/[.!?…。！？]["')»”’]*$/.test(a) ? `${a}.` : a} ${second}`.trim()
}

/** The sentence that says what was and was not changed: only what the ledger shows. */
export function changedSentence(run: RunView | undefined): string {
  if (!run) return ''
  const steps = run.receipt?.steps ?? run.steps
  if (steps === 0) return tr("pn.chat.ChatError.nothingOnAnyPageWas")
  const sent = sentCount(run)
  if (sent > 0) return sentSentence(run)
  const list = run.timeline.flatMap(t => (t.kind === 'step' ? [t.step] : []))
  const readOnly = list.length > 0 && list.every(s => { const v = verbOf(s.kind); return v === 'Browsed' || v === 'Read' })
  // 14.11 run-outcome: PAGES read, the same count as the answer's "Based on N pages it read" (the receipt's evidence), never the number of steps (opening a tab and reading it was "2 pages")
  const pages = run.receipt?.evidence?.pages?.length ?? new Set(list.filter(s => verbOf(s.kind) === 'Read').map(s => `${s.origin ?? ''}${s.path ?? ''}`)).size
  return readOnly ? tr("pn.chat.readNothingElse", { steps: pages }) : tr("pn.chat.ChatError.ranNothingWasSubmitted", { count: steps })
}

/** R101 BE-3 (I1): a run that ended because the model stopped with an announcement or a question left to read ("I'll check ... one moment") and did not pick the task up again
 *  after the runtime asked it to continue: it is an unfinished task, not an error. What it did is kept; Resume carries on from where it stopped. */
/** R101 RA-3: the run ended unfinished because the person asked for N pages to be opened and fewer were (core: runtime/evidence.ts shortfallOf); the answer it wrote stays on screen above the card. */
export function shortfallOf(run: RunView): { asked: number; read: number } | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.run_failed' && t.event.values?.shortfall === true) return { asked: Number(t.event.values.asked) || 0, read: Number(t.event.values.read) || 0 }
  }
  return undefined
}

export const isUnfinished = (run: RunView): boolean => run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.run_failed' && t.event.values?.unfinished === true)

/** R101 W-GAPS-B2: the run ended because the model chain refused to hand pages that stay on this computer to a model that is not on it (core: runtime/run-manager.ts stopForContent). */
export const isContentStop = (run: RunView): boolean => run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.content_stop')

/** The last "acp.failed" notice of a failed TURN of a hosted coding agent, as the card (core: acp/host.ts; words: run/WorkLog.tsx). */
export function agentTurnFailure(run: RunView): ChatErrorView | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'notice' || t.event.tpl !== 'acp.failed') continue
    const v = t.event.values ?? {}
    if (v.during !== 'turn') return undefined
    const who = typeof v.agent === 'string' && v.agent ? v.agent : tr("pn.chat.ChatError.theCodingAgent")
    const text = (NOTICE_TEXT['acp.failed']?.(v) ?? '').replace(/\s+/g, ' ').trim()
    const why = String(v.why ?? '')
    if (why === 'usage_limit') return { kind: 'plan', title: tr("pn.chat.ChatError.usageLimitReached"), text, canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
    if (why === 'model_unsupported') return { kind: 'other', title: tr("pn.chat.ChatError.canTUseThatModel", { who: who }), text, canRetry: true, modelProblem: true, actions: [{ ...CHANGE, primary: true }, { ...RETRY, primary: false }] }
    if (why === 'needs_login') return { kind: 'signin', title: tr("pn.chat.ChatError.isnTSignedIn", { who: who }), text, canRetry: true, modelProblem: false, actions: [RETRY] }
    return { kind: 'other', title: tr("pn.chat.ChatError.couldntFinish", { who }), text, canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  }
  return undefined
}

/** The run ended with words of its own in the person's language (a coding agent's turn failed, pages had to stay on this computer, an unfinished task, a shortfall): its card says them. The stream's own error that
 *  arrives after the run ended only carries the run's reason in the core's English, so it never replaces this card (chat/ChatView.tsx). */
export const runHasOwnWords = (run: RunView): boolean => isContentStop(run) || !!shortfallOf(run) || isUnfinished(run) || !!agentTurnFailure(run)

/** CREDIT17: the run holds a failure notice whose reason is the no-credits refusal (`guard_none_left`): whatever the run's end state or its own failure reason say, that is why it ended. */
export const noCreditsRun = (run: RunView): boolean => run.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.run_failed' && /guard_none_left/.test(String(t.event.values?.reason ?? '')))

export function runErrorView(run: RunView, providerName?: string): ChatErrorView {
  if (noCreditsRun(run)) return startRefusalView('none_left', tr("pn.chat.ChatError.noCreditsLeft")) as ChatErrorView // the limit card (credits strings from the meter), no Retry, no "nothing was changed" line
  // R101 W-GAPS-B2: the model failed and every model left is not on this computer while the task holds pages that stay on it: the engine's own sentence in the person's language (one card, no
  // developer text), Continue picks up from the checkpoint once a model on this computer is back
  if (isContentStop(run)) {
    const held = [...run.timeline].reverse().map(t => (t.kind === 'event' && t.event.type === 'notice' && t.event.tpl === 'notice.content_stop' ? t.event : undefined)).find(Boolean)
    const heldChat = held?.values?.why === 'held'
    const text = heldChat
      ? sayText({ id: 'say.content.held_stop', p: { model: (plainModelName(String(held?.values?.model ?? '')) || 'another model') } }, tr("say.content.held_stop", { model: (plainModelName(String(held?.values?.model ?? '')) || 'another model') }))
      : sayText({ id: 'say.content.stop' }, tr("say.content.stop"))
    return { kind: 'other', title: sayText({ id: 'say.notice.content_stop' }, tr("say.notice.content_stop")), text, canRetry: true, modelProblem: true, actions: [RETRY, CHANGE] }
  }
  const short = shortfallOf(run)
  if (short) {
    return { kind: 'other', title: tr("pn.chat.ChatError.aciraDidnTFinish"), text: `${sayText({ id: 'say.shortfall.reason', p: short }, tr("say.shortfall.reason", { asked: short.asked, read: short.read }))} ${changedSentence(run)}`.trim(), canRetry: true, modelProblem: false, actions: [{ id: 'resume', label: tr("dl.resume"), primary: true }, { id: 'change_model', label: tr("pn.chat.ChatError.changeModel") }] }
  }
  if (isUnfinished(run)) {
    const far = ledgerOf(run)
    return { kind: 'other', title: tr("pn.chat.ChatError.aciraDidnTFinish"), text: far ? `${sayText({ id: 'say.ledger.reason', p: far }, tr("say.ledger.reason", { done: far.done, total: far.total }))} ${changedSentence(run)}`.trim() : tr("pn.chat.ChatError.theAiStoppedBeforeThe", { run: changedSentence(run) }), canRetry: true, modelProblem: false, actions: [{ id: 'resume', label: tr("dl.resume"), primary: true }, { id: 'change_model', label: tr("pn.chat.ChatError.changeModel") }] }
  }
  // R101 conn: a coding agent that said its own turn failed (a usage limit, a model its account does not have, a sign-in): the card carries the agent's own sentence and what to do, not the generic "Something went wrong"
  const turn = agentTurnFailure(run)
  if (turn) return turn
  const v = describeError(runErrorText(run) || 'error', providerName)
  if (v.generic && !loggedRuns.has(run.runId)) { loggedRuns.add(run.runId); logGenericCard('run') }
  const quiet = v.kind === 'key' || v.kind === 'signin' || v.kind === 'no_model' || v.kind === 'busy'
  return { ...v, text: quiet ? v.text : andThen(v.text, changedSentence(run)) }
}

/** A2-11: the wait is over `seconds` after the error arrived (`at`), wherever the person has been meanwhile. It was counted from the moment the card was drawn, so a visit to another chat started it over:
 *  "Try again in 59 s" minutes after the error. A card that does not know when its error came counts from when it is first drawn, as before; the wait is never longer than `seconds`. */
function WaitButton({ seconds, at, label, primary, onClick }: { seconds: number; at?: number; label: string; primary?: boolean; onClick: () => void }) {
  const drawn = useRef(Date.now()), [beat, setBeat] = useState(0)
  const until = (at ?? drawn.current) + seconds * 1000
  const left = Math.min(seconds, Math.max(0, Math.ceil((until - Date.now()) / 1000)))
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => setBeat(n => n + 1), Math.max(40, until - Date.now() - (left - 1) * 1000)) // the moment the next second is over
    return () => clearTimeout(t)
  }, [left, until, beat])
  return <Key kind={primary ? 'main' : 'quiet'} disabled={left > 0} onClick={onClick}>{left > 0 ? tr("pn.chat.ChatError.tryAgainIn", { seconds: left }) : label}</Key>
}

/** One failure, one card: what happened, what to do, ONE main button. Used by the chat's transport error and the run's own error. */
export function ErrorCard({ view, onRetry, onContinue, resumable, className, role = 'alert', at }: { view: ChatErrorView; onRetry?: () => void; /** a task that already got somewhere picks up from its checkpoint instead of starting over */ onContinue?: () => void; resumable?: boolean; className?: string; role?: 'alert' | 'status'; /** when the error arrived: a wait counts from then (A2-11) */ at?: number }) {
  const retry = resumable && onContinue ? onContinue : onRetry
  const chatId = useApp(s => s.chatId)
  const [reviewing, setReviewing] = useState(false)
  if (view.kind === 'tasks_none_left') return <TasksGoneCard fallback={view.text} />
  if (view.kind === 'tasks_signin') return <SignInRefusedCard />
  if (view.kind === 'busy') return <BusyTasksCard onRetry={retry} title={view.title} /> // FLOW2: names the tasks that hold the slots, with a way out
  const act = (a: ErrorAction): void => {
    switch (a.id) {
      case 'retry': case 'wait': retry?.(); break
      case 'resume': (onContinue ?? retry)?.(); break // carries on from where it stopped; where nothing can continue it is the same as Try again
      case 'new_chat': newChat(); break
      case 'sign_in': case 'replace_key': case 'connect': openSettings('model'); break
      case 'change_model': break // opened by its own button (the model switcher, in place)
      case 'see_plans': openSettings('plans'); break
      case 'review_agent': setReviewing(true); break // the confirm sheet for a coding agent with limited isolation
    }
  }
  const shown = view.actions.filter(a => a.id === 'resume' ? !!(onContinue ?? retry) : (a.id !== 'retry' && a.id !== 'wait') || !!retry)
  // title, one line, at most two keys (the quieter first, the main one last); a third way out is a quiet word under them
  const ordered = [...shown.filter(a => !a.primary), ...shown.filter(a => a.primary)]
  const keyed = ordered.length > 2 ? [...ordered.slice(0, 1), ordered[ordered.length - 1]!] : ordered
  const spare = ordered.filter(a => !keyed.includes(a))
  const draw = (a: ErrorAction, key: boolean) => a.id === 'wait'
    ? <WaitButton key={a.id} seconds={a.seconds ?? 60} {...(at !== undefined ? { at } : {})} label={a.label} primary={a.primary} onClick={() => act(a)} />
    : a.id === 'change_model' ? <ModelChip key={a.id} chatId={chatId} asButton={{ label: a.label, primary: a.primary }} />
    : key ? <Key key={a.id} kind={a.primary ? 'main' : 'quiet'} onClick={() => act(a)}>{a.label}</Key>
    : <TextButton key={a.id} onClick={() => act(a)}>{a.label}</TextButton>
  return (
    <BoxCard kind="error" stands className={`ap-error ${className ?? ''}`.trim()} role={role} data-kind={view.kind} data-testid="error-card" title={view.title} line={view.text || undefined}
      keys={keyed.length ? <>{keyed.map(a => draw(a, true))}</> : undefined} foot={spare.length ? <>{spare.map(a => draw(a, false))}</> : undefined}>
      {reviewing && view.agentId && <AckSheet id={view.agentId} onClose={() => setReviewing(false)} onDone={() => { setReviewing(false); retry?.() }} />}
    </BoxCard>
  )
}

/** CARD1: is this the card of a task that did not START because Acira's safety server could not be reached (the typed reasons, or the sentence of a core that names none)? */
export function isAwayStart(message: string): boolean {
  const r = guardReasonOf(message)
  return r === 'away_limit' || r === 'unavailable' || (r === undefined && /safety server (can.?t be reached|isn.?t ready)/i.test(message))
}

export function ChatError({ error, onRetry, onContinue, providerName, quiet, errorAt }: { error: Error; onRetry?: () => void; /** a task that stopped unfinished picks up from where it stopped (the card's Resume) instead of starting over */ onContinue?: () => void; providerName?: string; /** CARD1: a task is starting or running in this chat now: an old "can't be reached" card gets no button (it would start the task twice) */ quiet?: boolean; /** CARD1: when this error arrived (a run started after it is the person's own resend) */ errorAt?: number }) {
  const v = describeError(error.message, providerName)
  const awayCard = v.kind === 'unreachable' && isAwayStart(error.message)
  const away = useGuardAway()
  const shownAt = useRef(Date.now())
  // CARD1: the card of a refused start reads the flag once when it appears (a reload of the panel loses the push); no timer, no repeat: the shell's push moves it after that
  useEffect(() => { if (awayCard) void readGuardLink() }, [awayCard])
  const genericLogged = useRef(false)
  useEffect(() => { if (v.generic && !genericLogged.current) { genericLogged.current = true; logGenericCard((error as { name?: string }).name === 'IpcError' ? 'start' : 'stream', error) } })
  // what was and was not changed comes from the chat's latest run, when it has one
  const chatId = useApp(s => s.chatId)
  const last = useStore(runsStore, s => (chatId ? runsOfChat(s, chatId).at(-1) : undefined))
  const run = last?.state === 'error' ? last : undefined
  const text = run && v.kind !== 'key' && v.kind !== 'signin' && v.kind !== 'no_model' && v.kind !== 'busy' && v.kind !== 'chat_busy' ? andThen(v.text, changedSentence(run)) : v.text
  const resumes = v.actions.some(a => a.id === 'resume') && !!onContinue
  // CARD1: the safety server is back: the same card says so in a calm line with the same Try again button. NOTHING starts by itself (the person may have moved on). A task that is starting or running in this chat
  // (a resend, a new task) makes the old card quiet: no button, so the task cannot be started twice.
  const newerRun = useStore(runsStore, s => !!chatId && runsOfChat(s, chatId).some(r => r.startedAt > (errorAt ?? shownAt.current)))
  if (awayCard) {
    const still = quiet === true || newerRun
    const view: ChatErrorView = !away
      ? { ...v, title: tr("pn.chat.ChatError.awayBackTitle"), text: still ? '' : tr("pn.chat.ChatError.awayBackText"), canRetry: !still, actions: still ? [] : [RETRY] }
      : still ? { ...v, canRetry: false, actions: [] } : v
    return <ErrorCard view={view} onRetry={still ? undefined : onRetry} role={away ? 'alert' : 'status'} />
  }
  return <ErrorCard view={{ ...v, text }} onRetry={onRetry} {...(resumes ? { onContinue, resumable: true } : {})} {...(errorAt !== undefined ? { at: errorAt } : {})} />
}
