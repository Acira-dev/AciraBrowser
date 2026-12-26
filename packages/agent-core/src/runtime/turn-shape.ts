// SPDX-License-Identifier: AGPL-3.0-only
// A task must never end silently. Dogfood (E, round 4): 3 of ~14 live runs on a small local model ended "Done in 0:02, 0 steps" with no text and no
// error: the model answered with nothing (an empty reply, or only "thinking"). This module reads the SHAPE of a finished turn so the run manager
// can retry once and, failing that, say so in plain words.

import type { UIMessage } from 'ai'

/**
 * - `answered`: the turn ends with text the person can read.
 * - `tools_only`: it did things (tool calls) but wrote no words after the last one: no answer, no "I could not".
 * - `empty`: nothing at all (no text, no tool call; "reasoning" alone does not count, the person never sees it as an answer).
 */
export type TurnShape = 'answered' | 'tools_only' | 'empty'

const isToolPart = (type: string): boolean => type.startsWith('tool-') || type === 'dynamic-tool'

// JOB0 W2: inline reasoning blocks are removed WHOLE (tags and the text inside), as hermes-agent agent/agent_runtime_helpers.py `strip_think_blocks` (MIT, Nous Research): closed pairs first
// (case-insensitive), then an unterminated open tag at a block boundary (line start) with everything after it, then stray orphan tags. The tag list is agent/think_scrubber.py THINK_TAG_NAMES.
// A local model (Ollama, Qwen, MiniMax) writes its thinking into the reply text: a reply that is ONLY thinking is empty, the empty-reply ladder must start.
const THINK_TAG_NAMES = ['think', 'thinking', 'reasoning', 'thought', 'REASONING_SCRATCHPAD', '思考', '反思', '推理', '推敲', 'mm:think']
const NAMES_RE = THINK_TAG_NAMES.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const CLOSED_THINK_RES = THINK_TAG_NAMES.map((n) => new RegExp(`<${n}>[\\s\\S]*?</${n}>`, 'gi'))
const UNTERMINATED_THINK_RE = new RegExp(`(?:^|\\n)[ \\t]*<(?:${NAMES_RE})(?!\\w)[^>]*>[\\s\\S]*$`, 'i')
const ORPHAN_THINK_RE = new RegExp(`</?(?:${NAMES_RE})>\\s*`, 'gi')
/** hermes turn_empty_response.py `_INLINE_THINK_RE`: the reply text itself carries a thinking tag (Ollama puts <think> in the content, not in a reasoning field). */
const INLINE_THINK_RE = /<think>|<thinking>|<reasoning>/i

/** Pure: the visible text of a reply, with every inline thinking block taken out whole. */
export function stripThinkBlocks(text: string): string {
  let out = String(text ?? '')
  if (!out) return ''
  for (const re of CLOSED_THINK_RES) out = out.replace(re, '')
  out = out.replace(UNTERMINATED_THINK_RE, '')
  return out.replace(ORPHAN_THINK_RE, '')
}

export function turnShape(message: Pick<UIMessage, 'parts'> | undefined): TurnShape {
  let lastText = -1
  let lastTool = -1
  const parts = message?.parts ?? []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as { type?: string; text?: string }
    const type = String(p.type ?? '')
    if (type === 'text' && typeof p.text === 'string' && stripThinkBlocks(p.text).trim().length > 0) lastText = i
    else if (isToolPart(type)) lastTool = i
  }
  if (lastText < 0 && lastTool < 0) return 'empty'
  return lastTool > lastText ? 'tools_only' : 'answered'
}

/** What the model is told before the retry. One trusted line; no page or tool text. */
export const EMPTY_TURN_NOTE =
  '[Acira] Your last reply was empty. Reply now: either make the next tool call to continue the task, or answer the person in plain words (what you found, or what you could not do and why).'

export const NO_ANSWER_NOTE =
  '[Acira] You finished the steps but wrote no answer for the person. Write it now in plain words: what you did, what you found, and anything that is left or did not work. Do not call more tools unless something is still missing.'

/** The plain sentence the person sees when the model returned nothing twice. No tool or provider words. */
export const EMPTY_TURN_REASON = 'The model kept returning an empty answer, so Acira stopped. Nothing was changed. Try again, or switch to another model in Settings.'

// ---- EXEC5b item 3: the empty-reply ladder ---------------------------------------------------------------------------------------------
// Rungs and numbers follow hermes-agent agent/turn_empty_response.py `recover_empty_response` / `_retry_empty` and session_rules/turns.py (MIT, Nous Research):
// one nudge after tool results, a thinking-only reminder at most twice, then up to three plain retries with jittered backoff (base 5 s, max 60 s, jitter 0.5), then the
// next model of the chain, then the failure card. The hint rides on the request for the retry only (never stored in the chat history: the cached prefix stays the same).

/** Hermes `_EMPTY_TOOL_RESPONSE_NUDGE`, in our own words. */
export const POST_TOOL_EMPTY_NOTE =
  '[Acira] You ran tool calls and then replied with nothing. Process the tool results above and carry on: make the next tool call, or write the answer for the person.'
/** Hermes `_CODEX_INCOMPLETE_NUDGE`, in our own words. */
export const THINKING_ONLY_NOTE =
  '[Acira] Your last reply held only your internal reasoning and no visible answer or tool call. Do not keep thinking: write the answer in plain words now, or make the tool call you were planning.'
export const EMPTY_PLAIN_RETRIES = 3
export const EMPTY_THINKING_RETRIES = 2
export const EMPTY_BACKOFF_BASE_MS = 5_000
export const EMPTY_BACKOFF_MAX_MS = 60_000
export const EMPTY_BACKOFF_JITTER = 0.5

/** hermes-agent `jittered_backoff`: min(base * 2^(n-1), max) plus a random share (0..jitter) of it. `rand` is injectable for tests. */
export function emptyBackoffMs(attempt: number, rand: () => number = Math.random): number {
  const delay = Math.min(EMPTY_BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1), EMPTY_BACKOFF_MAX_MS)
  return Math.round(delay + rand() * EMPTY_BACKOFF_JITTER * delay)
}

/** True when the turn wrote no visible words but did produce reasoning (a thinking-only reply). */
export function thinkingOnly(message: Pick<UIMessage, 'parts'> | undefined): boolean {
  if (turnShape(message) !== 'empty') return false
  return (message?.parts ?? []).some((p) => {
    const q = p as { type?: string; text?: string }
    const text = String(q.text ?? '')
    // a structured reasoning part, or (hermes `_has_inline_thinking`) a text part that carries an inline thinking tag
    return (q.type === 'reasoning' && text.trim().length > 0) || (q.type === 'text' && INLINE_THINK_RE.test(text))
  })
}

export interface EmptyLadderState {
  thinking: number
  postTool: boolean
  plain: number
}
export type EmptyLadderStep =
  | { kind: 'retry'; hint: string; waitMs: number }
  | { kind: 'next_model' }
  | { kind: 'give_up' }

/**
 * The next rung for an empty reply. `afterTools`: the chat ends on tool results (the model has just seen them). Pure: the caller keeps `state` per run and
 * resets it when a turn makes progress. `local` skips the backoff wait (a model on this computer has nothing to recover from).
 */
export function emptyLadderStep(state: EmptyLadderState, ctx: { thinking: boolean; afterTools: boolean; local?: boolean; rand?: () => number; chain?: boolean }): EmptyLadderStep {
  if (ctx.thinking && state.thinking < EMPTY_THINKING_RETRIES) {
    state.thinking++
    return { kind: 'retry', hint: THINKING_ONLY_NOTE, waitMs: 0 }
  }
  if (ctx.afterTools && !ctx.thinking && !state.postTool) {
    state.postTool = true
    return { kind: 'retry', hint: POST_TOOL_EMPTY_NOTE, waitMs: 0 }
  }
  if (state.plain < EMPTY_PLAIN_RETRIES) {
    state.plain++
    return { kind: 'retry', hint: ctx.afterTools ? POST_TOOL_EMPTY_NOTE : EMPTY_TURN_NOTE, waitMs: ctx.local ? 0 : emptyBackoffMs(state.plain, ctx.rand) }
  }
  if (ctx.chain) return { kind: 'next_model' }
  return { kind: 'give_up' }
}

// ---- R101 I1: a turn that ends on an announcement ("I'll search for the steak now. One moment please.") -------------------------------
// The founder's local qwen3 8B runs ended after 3 to 8 of 60 steps on such a turn and showed "Done". The step's own nudge (announce-nudge.ts)
// re-asks once; when the turn still ends that way the run manager continues it with this note (bounded), and failing that ends the run
// with a plain reason and Resume, never "Done".

/** The turn's last words (after its last tool call), or '' when it has none. */
export function lastWords(message: Pick<UIMessage, 'parts'> | undefined): string {
  const parts = message?.parts ?? []
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i] as { type?: string; text?: string }
    const type = String(p.type ?? '')
    if (isToolPart(type)) return ''
    if (type === 'text' && typeof p.text === 'string' && p.text.trim()) return stripThinkBlocks(p.text).trim()
  }
  return ''
}

/** Did the turn call any tool (real progress)? */
export function turnActed(message: Pick<UIMessage, 'parts'> | undefined): boolean {
  return (message?.parts ?? []).some((p) => isToolPart(String((p as { type?: string }).type ?? '')))
}

export const UNFINISHED_TURN_NOTE =
  '[Acira] The task is not finished: your last reply only said what you would do next. Do it now with the tool call, or, if the task is done or cannot be done, answer the person in plain words (what you found, or what is left and why).'

/** What the person reads when the model kept stopping before finishing. No tool or provider words. */
export const UNFINISHED_REASON = 'The model kept stopping before finishing the task (it said what it would do next, then did not do it). Nothing more was done. Press Resume to let it continue, or switch to another model in Settings.'

/** Continuations of unfinished turns in a row without a tool call between them, and in the whole run. */
export const MAX_UNFINISHED_IN_A_ROW = 2
export const MAX_CONTINUATIONS = 6

/**
 * Agent review 2 (review O3, 19 Dec 2026): the model DECLINED the request (its provider's finish reason `content-filter`, Anthropic's stop reason `refusal`). It used to read as an empty reply: two
 * nudges, the next model of the chain, then "The model kept returning an empty answer", and the person was never told it was a refusal (an unattended run simply ended). Now: said at once, the model
 * the person chose is kept, nothing is retried. Plain words, the normal way on.
 */
export const MODEL_REFUSED_REASON = 'The model declined this request, so Acira stopped. Nothing more was done. Rephrase the task, or pick another model in Settings.'
/** review O3: the reply stopped at the model's own output limit (finish reason `length`): the model is asked to go on from where it stopped, never to start over. */
export const CUT_OFF_TURN_NOTE =
  '[Acira] Your last reply was cut off by the model\'s output limit. Continue it from exactly where it stopped: do not repeat what you already wrote. Keep the rest short.'
/** How many cut-off replies in a run are continued before the run ends as unfinished (with Resume): each continuation also counts against MAX_CONTINUATIONS. */
export const MAX_CUT_OFF_CONTINUATIONS = 2
export const CUT_OFF_REASON = "The model's answer was cut off by its output limit, so it is not complete. What it wrote is kept. Press Resume to let it continue, or ask for a shorter answer."


/**
 * STOP1 (RULED 14 Dec 2026, the team; the founder's real run): the model's own checklist (set_progress) still has open items while its turn ended WITHOUT a final answer. The run does not end quietly "done": the model is
 * told once per turn (bounded by MAX_UNFINISHED_IN_A_ROW / MAX_CONTINUATIONS, like every other continuation) and, when the bound is reached, the run ends with the honest "not finished" card and Resume. Counts only; the items'
 * words are the model's own and are never put back into a note.
 */
export function openProgressOf(progress: ReadonlyArray<{ status: string }>): { open: number; done: number; total: number } {
  const total = progress.length
  const done = progress.filter((i) => i.status === 'done').length
  return { open: total - done, done, total }
}

/** The one trusted line the model is told when its checklist still has open items and it wrote no answer. No page, tool or checklist text. */
export function openProgressNote(open: number): string {
  return `[Acira] Your checklist still has ${open} open item${open === 1 ? '' : 's'} and you wrote no answer. Do the open ${open === 1 ? 'item' : 'items'} now with the tools; if one cannot be done (a page is blocked, something is missing), say plainly what is left and why in your answer to the person.`
}
