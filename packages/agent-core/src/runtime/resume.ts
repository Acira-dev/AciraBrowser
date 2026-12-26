// SPDX-License-Identifier: AGPL-3.0-only
// AC-16: a provider error in the MIDDLE of a run (429, 5xx / overloaded, network) must not end the task. The run keeps its transcript (the
// partial turn is persisted by the stream's onFinish), waits with backoff and picks up where it stopped. If the person configured a
// fallback model the chain (providers/fallback.ts) switches on the retry's first request. Only errors a retry can plausibly cure resume;
// a rejected key, a full context, a content filter or a missing model end the run as before.

import { type ChatErrorCode, parseChatError, toChatError } from '../providers/chat-error'

/** Automatic resumes per run (each one waits with backoff first). After that the run ends and the person can press Continue. */
export const MAX_AUTO_RESUMES = 4

export interface TurnFailure {
  code: ChatErrorCode
  retryable: boolean
  /** EXEC3 port 3: the request did not fit the model's window (not the "message could not be sent" kind): compress and retry instead of ending. */
  overflow?: boolean
  statusCode?: number
  retryAfterSeconds?: number
}

const RESUMABLE: ReadonlySet<ChatErrorCode> = new Set<ChatErrorCode>(['rate_limited', 'provider_unavailable', 'connection_failed', 'timeout'])

/** Classifies what the agent loop reported (the serialized ChatError envelope) or a thrown error. Never throws. */
export function failureOf(envelope: string | undefined, thrown?: unknown, secrets: ReadonlyArray<string | undefined> = []): TurnFailure {
  const parsed = envelope ? parseChatError(envelope) : null
  const e = parsed ?? (thrown !== undefined ? toChatError(thrown, { secrets }) : undefined)
  if (!e) return { code: 'unknown', retryable: false }
  return {
    code: e.code,
    retryable: e.retryable,
    ...(e.code === 'context_length' && e.title === CONVERSATION_TOO_LONG ? { overflow: true } : {}),
    ...(e.statusCode !== undefined ? { statusCode: e.statusCode } : {}),
    ...(e.retryAfterSeconds !== undefined ? { retryAfterSeconds: e.retryAfterSeconds } : {}),
  }
}

export function isAutoResumable(f: TurnFailure | undefined): boolean {
  return !!f && f.retryable && RESUMABLE.has(f.code)
}

/** The longest wait the run honours when the SERVICE named it (Retry-After / "retry in N s"): R101 LAND9b, a plan's throttle names 40-470 s. Without a server-named wait the cap stays 60 s. */
export const MAX_NAMED_WAIT_MS = 300_000

/**
 * EXEC2 port E (nanobrowser src/llm/stream.ts and browser-use agent/loop.py on_model_request_error: bounded retries with backoff, Retry-After honoured): the pauses before an
 * automatic resume of a temporary service fault (overloaded / 5xx / dropped connection / silence) are 2, 6, 15 and 40 seconds (63 s in all; a service busy for longer gets the
 * Continue button, not an endless wait).
 */
export const TRANSIENT_BACKOFF_MS: readonly number[] = [2_000, 6_000, 15_000, 40_000]
/** A server-named wait on a non-429 fault (a 503 with Retry-After) is honoured up to this. */
const MAX_NAMED_TRANSIENT_MS = 120_000

/** Wait before resume number `attempt` (1-based): 429 honors Retry-After (up to 5 min; retrying earlier would only be refused again and use up a resume) and otherwise backs off from 5 s (cap 60 s); the rest follow TRANSIENT_BACKOFF_MS (a named Retry-After longer than the step counts, up to 2 min). */
export function backoffMs(f: TurnFailure, attempt: number): number {
  const n = Math.max(1, attempt)
  if (f.code === 'rate_limited') {
    const named = (f.retryAfterSeconds ?? 0) * 1000
    return Math.min(named > 0 ? MAX_NAMED_WAIT_MS : 60_000, Math.max(named, 5_000 * 2 ** (n - 1)))
  }
  const step = TRANSIENT_BACKOFF_MS[Math.min(n, TRANSIENT_BACKOFF_MS.length) - 1]!
  const named = (f.retryAfterSeconds ?? 0) * 1000
  return named > step ? Math.min(named, MAX_NAMED_TRANSIENT_MS) : step
}

/** What the person sees ("the model service is overloaded"), no provider text. */
export function describeFailure(f: TurnFailure): string {
  switch (f.code) {
    case 'rate_limited':
      return 'the model provider is limiting requests'
    case 'provider_unavailable':
      return 'the model provider is overloaded or down'
    case 'connection_failed':
      return 'the model provider could not be reached'
    case 'timeout':
      // Q-REL: the stall guard (providers/stall-guard.ts) fires after about a minute of silence
      return "the model isn't responding"
    default:
      return 'the model provider returned an error'
  }
}

/** The card heading chat-error gives a request that did not fit the window (an InvalidPromptError, which shares the code, has another heading). */
const CONVERSATION_TOO_LONG = 'Conversation too long'

/**
 * EXEC3 port 3 (Hermes Agent, MIT, Nous Research: agent/error_classifier.py `should_compress` + agent/context_compressor.py: a "context length exceeded" answer is compressed and retried, not an end):
 * at most two compressed retries per run. Each one lowers the share of the window the history may fill (the compaction of agent/compaction.ts then shortens the oldest tool
 * results first, keeps the person's messages, the task list and the newest steps), so the second is tighter than the first.
 */
export const MAX_OVERFLOW_RETRIES = 2
export const OVERFLOW_WINDOW_SHARE: readonly number[] = [1, 0.6, 0.35]

/** The one-line trusted note the model gets after a compressed retry: what changed, and that nothing already done is to be redone. No provider text. */
export function overflowNote(stepsDone: number): string {
  return `[Acira] The conversation had grown past what the model can take, so older tool results were shortened to one line each (the person's messages, your task list and the latest steps are unchanged). ${stepsDone} step${stepsDone === 1 ? ' was' : 's were'} done before this: that work is done, so do not repeat actions that already succeeded or that changed something. If you need a detail that was shortened, look at the page again.`
}

/** The one-line trusted note the model gets on a resumed turn: no provider text, nothing untrusted. */
export function resumeNote(f: TurnFailure, stepsDone: number): string {
  return `[Acira] The previous attempt stopped after ${stepsDone} step${stepsDone === 1 ? '' : 's'} because ${describeFailure(f)}. Continue the task from where you left off: what you already did (above) is done, so do not repeat actions that already succeeded; if you are unsure of the page state, look at it first.`
}
