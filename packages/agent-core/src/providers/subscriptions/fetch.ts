// SPDX-License-Identifier: AGPL-3.0-or-later
// The custom fetch each subscription model runs through. It adds the signed-in credential to every request (refreshing it
// first when it is about to expire), adapts the request to the subscription's backend, retries once after a 401 with a
// forced refresh, and turns "signed out" and "plan limit reached" into plain words the chat shows (the HTTP status is kept,
// so the AI SDK and chat-error classify it as before).
//
// Request shapes follow the public open-source clients named in defs.ts:
//   Codex backend: BrowserOS apps/server/src/lib/clients/oauth/codex-fetch.ts (AGPL-3.0-or-later, Copyright 2025 BrowserOS)
//                  and pi-mono packages/ai/src/api/openai-codex-responses.ts (MIT, Copyright (c) 2025 Mario Zechner)
//   Claude OAuth:  pi-mono packages/ai/src/api/anthropic-messages.ts (MIT)
//   Copilot:       BrowserOS copilot-fetch.ts (AGPL) and pi-mono api/github-copilot-headers.ts (MIT)
//   Code Assist:   gemini-cli packages/core/src/code_assist/{server,converter}.ts (Apache-2.0, Copyright Google LLC)
// See THIRD_PARTY_NOTICES.md. Modified for Acira.

import { appendFileSync } from 'node:fs'
import { subscriptionWireLogFile } from './test-overrides'
import { createHash, randomUUID } from 'node:crypto'
import { noteHeaders, usageResetSec } from '../../usage/service'
import { classifyLimit } from '../quota'
import type { FetchLike } from './oauth-util'
import { providerCodes, providerReason, SubscriptionError } from './oauth-util'
import {
  CLAUDE_CODE_IDENTITY,
  CLAUDE_CODE_VERSION,
  CODEX_ORIGINATOR,
  COPILOT_API_VERSION,
  COPILOT_HEADERS,
  type Endpoints,
  type SubscriptionApi,
  type SubscriptionCredential,
  type SubscriptionDef,
} from './defs'

/**
 * The signed-in credential, fresh. `force` refreshes even when it has not expired (after a 401); `stale` is the access token that was refused: when it is no longer the
 * current one, another request already renewed it and the current credential is returned (a refresh token is single use at the provider: never spent for nothing).
 */
export interface AuthSource {
  get(opts?: { force?: boolean; stale?: string }): Promise<SubscriptionCredential>
}

/** What a provider answered to a failed request, as non-secret facts (never the raw body). */
export interface ProviderFailure {
  status: number
  /** The provider's own error code / type words (`usage_limit_reached`, `invalid_grant`, ...). */
  code?: string
  type?: string
  /** The provider's own sentence, short. */
  message?: string
  planType?: string
  /** Epoch seconds when a limit resets, when the provider says. */
  resetsAtSec?: number
}

/** Reads the error shapes of chatgpt.com/backend-api/codex (`{error:{type,message,plan_type,resets_at,resets_in_seconds}}`, `{detail}`) and api.openai.com. */
export function providerFailure(status: number, text: string): ProviderFailure {
  let json: Record<string, unknown> | null = null
  try {
    const v = JSON.parse(text) as unknown
    json = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    /* not JSON (an HTML block page, an empty body) */
  }
  const err = json?.error && typeof json.error === 'object' ? (json.error as Record<string, unknown>) : undefined
  const words = providerReason({ ok: false, status, json, text })
  const { code, type } = providerCodes(json)
  const plan = typeof err?.plan_type === 'string' ? err.plan_type.toLowerCase() : undefined
  const resetsAt = typeof err?.resets_at === 'number' ? err.resets_at : typeof err?.resets_in_seconds === 'number' ? Date.now() / 1000 + err.resets_in_seconds : undefined
  return { status, ...(code ? { code } : {}), ...(type ? { type } : {}), ...(words.startsWith('HTTP ') ? {} : { message: words }), ...(plan ? { planType: plan } : {}), ...(resetsAt ? { resetsAtSec: resetsAt } : {}) }
}

/** The error codes that mean "this account has used up its allowance" (codex-rs UsageLimitReached / UsageNotIncluded, OpenAI quota codes). */
export const LIMIT_CODE = /usage_limit_reached|usage_not_included|insufficient_quota|rate_limit_exceeded|limit_reached/i

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** 401 with plain words: the AI SDK raises APICallError(401) and the chat says what to do. */
export function signedOutResponse(def: SubscriptionDef, error?: unknown, detail?: string): Response {
  const reason = error instanceof SubscriptionError && error.code !== 'signed_out' ? ` (${error.message})` : detail ? ` (${detail})` : ''
  // One body every SDK parses: Anthropic wants top-level type:'error'; Google wants a numeric code; OpenAI reads error.message.
  return jsonResponse(401, {
    type: 'error',
    error: {
      type: 'authentication_error',
      code: 401,
      status: 'UNAUTHENTICATED',
      message: `Your ${def.name} sign-in has expired or was revoked. Sign in again in Settings > Model.${reason}`,
    },
  })
}

function whenText(resetsAtSec?: number, retryAfterSec?: number): string {
  const secs = resetsAtSec ? resetsAtSec - Date.now() / 1000 : retryAfterSec
  if (!secs || !Number.isFinite(secs) || secs <= 0) return ''
  const mins = Math.round(secs / 60)
  if (mins < 1) return ' Try again in under a minute.'
  if (mins < 120) return ` Try again in about ${mins} min.`
  return ` Try again in about ${Math.round(mins / 60)} h.`
}

/** The sentence for a used-up allowance, shared by the HTTP 429 path and the in-stream `response.failed` path. */
function limitMessage(def: SubscriptionDef, a: { notIncluded: boolean; planLimit: boolean; plan?: string; resetsAt?: number; retryAfter?: number }): string {
  if (a.notIncluded) return `Your ${def.planLabel} does not include this model. Pick another model in Settings > Model.`
  if (a.planLimit) return `Your ${def.planLabel}'s usage limit is reached${a.plan ? ` (${a.plan} plan)` : ''}.${whenText(a.resetsAt, a.retryAfter)} You can switch to another model in Settings > Model.`
  return `${def.name} is limiting requests right now.${whenText(a.resetsAt, a.retryAfter) || ' Acira tries again in a moment.'}`
}

/** Marks an answer that already carries the plain sentence (a stream's limit failure turned into a 429), so it is not worded twice. */
const WORDED = 'x-acira-worded'

/**
 * REVIEW: a per-minute / per-second limit of a signed-in plan (Google answers 429 RESOURCE_EXHAUSTED "Resource has been exhausted (e.g. check quota)" with a RetryInfo of a few seconds) is a short burst limit that a retry cures,
 * not a used-up plan: the bare word "quota" in that standard sentence must not end a run (an unattended one most of all). `retryAfter` is the provider's own delay when it names one. Undefined = not such an answer.
 */
function burstLimit(status: number, text: string): { retryAfter?: number } | undefined {
  const v = classifyLimit(status, text)
  if (!v || v.quota) return undefined
  // the words say the allowance itself is gone (daily / monthly / "you exceeded your quota" / billing): a plan wall even when the answer carries no quota id
  if (/daily|monthly|weekly|per[- ]day|exceeded your|exhausted your|billing|upgrade|usage[_ ]limit|limit[_ ]reached/i.test(text.replace(/\(e\.g\.,? check quota\)/gi, ''))) return undefined
  return v.retryAfterSeconds !== undefined && v.retryAfterSeconds > 120 ? undefined : { ...(v.retryAfterSeconds !== undefined ? { retryAfter: v.retryAfterSeconds } : {}) }
}

function limitJson(def: SubscriptionDef, status: number, a: { providerCode: string; text: string; plan?: string; resetsAt?: number; retryAfter?: number }, headers: Record<string, string> = {}): Response {
  const notIncluded = /usage_not_included|not_included|plan_not_supported/i.test(a.providerCode)
  const burst = !notIncluded && !a.plan && !a.resetsAt ? burstLimit(status, a.text) : undefined
  if (burst?.retryAfter !== undefined && a.retryAfter === undefined) {
    a = { ...a, retryAfter: burst.retryAfter }
    headers = { ...headers, 'retry-after': String(burst.retryAfter) }
  }
  const waitSec = a.resetsAt ? a.resetsAt - Date.now() / 1000 : a.retryAfter
  // A plan / usage limit (resets in minutes or hours) vs a short burst limit (a retry in a few seconds helps)
  const planLimit = notIncluded || !!a.plan || (!burst && /usage_limit|limit_reached|quota|insufficient/i.test(`${a.providerCode} ${a.text}`)) || (waitSec !== undefined && waitSec > 120)
  const message = limitMessage(def, { notIncluded, planLimit, ...(a.plan ? { plan: a.plan } : {}), ...(a.resetsAt ? { resetsAt: a.resetsAt } : {}), ...(a.retryAfter ? { retryAfter: a.retryAfter } : {}) })
  // `reason` marks a plan limit for chat-error: it is not retried (it resets in minutes or hours), but a fallback chain still switches
  return jsonResponse(status, { type: 'error', error: { type: 'rate_limit_error', code: status, status: 'RESOURCE_EXHAUSTED', ...(planLimit ? { reason: 'subscription_limit' } : {}), message } }, { ...headers, [WORDED]: '1' })
}

/** 429 with plain words ("your plan's usage limit is reached"); keeps the status and Retry-After. */
export async function limitResponse(def: SubscriptionDef, res: Response): Promise<Response> {
  if (res.headers.get(WORDED)) return res
  const text = await res.text().catch(() => '')
  const f = providerFailure(res.status, text)
  const retryAfter = Number(res.headers.get('retry-after') ?? '') || undefined
  const headers: Record<string, string> = {}
  if (res.headers.get('retry-after')) headers['retry-after'] = res.headers.get('retry-after') as string
  return limitJson(def, res.status, { providerCode: `${f.code ?? ''} ${f.type ?? ''}`.trim(), text, ...(f.planType ? { plan: f.planType } : {}), ...((f.resetsAtSec ?? usageResetSec(`sub-${def.id}`)) ? { resetsAt: (f.resetsAtSec ?? usageResetSec(`sub-${def.id}`))! } : {}), ...(retryAfter ? { retryAfter } : {}) }, headers)
}

function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
}

function bodyJson(init: RequestInit | undefined): Record<string, unknown> | undefined {
  if (typeof init?.body !== 'string') return undefined
  try {
    const v = JSON.parse(init.body) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Replaces the placeholder API base the SDK was built with by the account's own base (Copilot proxy-ep, Qwen resource_url). */
function rebase(url: string, placeholder: string, base: string | undefined): string {
  if (!base || base === placeholder) return url
  return url.startsWith(placeholder) ? base.replace(/\/+$/, '') + url.slice(placeholder.length) : url
}

// ---------------------------------------------------------------------------------------------
// Codex backend
// ---------------------------------------------------------------------------------------------

function textOfContent(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).filter(Boolean).join('\n')
  return ''
}

/**
 * The fields chatgpt.com/backend-api/codex/responses accepts (pi-mono api/openai-codex-responses.ts buildRequestBody; the Codex CLI sends the
 * same set). The public Responses API takes more (max_output_tokens, temperature, top_p, metadata, truncation, user, previous_response_id,
 * safety_identifier, prompt_cache_retention, top_logprobs, max_tool_calls ...) and this backend answers 400 "Unsupported parameter" to them.
 */
const CODEX_BODY_FIELDS = ['model', 'input', 'instructions', 'include', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'text', 'prompt_cache_key', 'service_tier'] as const

/** The Codex backend needs: stream, store:false, `instructions`, only the fields it knows, no item ids or references. */
export function adaptCodexBody(json: Record<string, unknown>): { body: Record<string, unknown>; wantedStream: boolean } {
  const wantedStream = json.stream === true
  const out: Record<string, unknown> = { stream: true, store: false }
  for (const k of CODEX_BODY_FIELDS) if (json[k] !== undefined) out[k] = json[k]
  const input = Array.isArray(json.input) ? (json.input as Array<Record<string, unknown>>) : []
  const instructions: string[] = typeof json.instructions === 'string' && json.instructions ? [json.instructions] : []
  const kept: Array<Record<string, unknown>> = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'item_reference') continue
    if ((item.role === 'system' || item.role === 'developer') && (item.type === undefined || item.type === 'message')) {
      const t = textOfContent(item.content)
      if (t) instructions.push(t)
      continue
    }
    const { id: _id, ...rest } = item
    kept.push(rest)
  }
  out.input = kept
  out.instructions = instructions.join('\n\n') || 'You are a helpful assistant.'
  const include = new Set(Array.isArray(json.include) ? (json.include as string[]) : [])
  include.add('reasoning.encrypted_content')
  out.include = [...include]
  return { body: out, wantedStream }
}

/** For a non-streaming SDK call: read the SSE stream and answer with the final response object as JSON. */
export async function sseToFinalJson(res: Response, def?: SubscriptionDef): Promise<Response> {
  const text = await res.text()
  let final: Record<string, unknown> | undefined
  let failure: Record<string, unknown> | undefined
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n')
    if (!data || data === '[DONE]') continue
    try {
      const ev = JSON.parse(data) as { type?: string; response?: Record<string, unknown>; error?: Record<string, unknown> }
      if ((ev.type === 'response.completed' || ev.type === 'response.done' || ev.type === 'response.incomplete') && ev.response) final = ev.response
      else if (ev.type === 'response.failed') failure = (ev.response?.error as Record<string, unknown> | undefined) ?? { message: 'The model request failed.' }
      else if (ev.type === 'error') failure = ev.error ?? (ev as Record<string, unknown>)
    } catch {
      /* skip a malformed event */
    }
  }
  if (final) return jsonResponse(200, final)
  const limitCode = `${typeof failure?.code === 'string' ? failure.code : ''} ${typeof failure?.type === 'string' ? failure.type : ''}`.trim()
  if (def && failure && LIMIT_CODE.test(limitCode)) {
    const plan = typeof failure.plan_type === 'string' ? failure.plan_type.toLowerCase() : undefined
    const resetsAt = typeof failure.resets_at === 'number' ? failure.resets_at : typeof failure.resets_in_seconds === 'number' ? Date.now() / 1000 + failure.resets_in_seconds : undefined
    return limitJson(def, 429, { providerCode: limitCode, text: String(failure.message ?? ''), ...(plan ? { plan } : {}), ...(resetsAt ? { resetsAt } : {}) })
  }
  // EXEC2 port E: an in-stream failure that says the SERVICE is at fault (server_error / overloaded / unavailable) is a temporary 503 the run retries, not a 400 it gives up on
  const transient = failure !== undefined && /server_error|overloaded|service_unavailable|unavailable|internal error|temporarily/i.test(`${limitCode} ${String(failure.message ?? '')}`)
  return jsonResponse(transient ? 503 : failure ? 400 : 502, { type: 'error', error: { message: String(failure?.message ?? 'The model ended its answer without a result.'), ...(typeof failure?.code === 'string' ? { code: failure.code } : {}) } })
}

/**
 * A streamed Codex answer can fail AFTER the HTTP 200 with an `error` / `response.failed` event that carries `usage_limit_reached` (the
 * HTTP 429 path never sees it). Those events get the same plain sentence; every other event passes through byte for byte.
 */
export function limitAwareSse(body: ReadableStream<Uint8Array>, def: SubscriptionDef): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  const rewrite = (block: string): string => {
    if (!/response\.failed|"type"\s*:\s*"error"/.test(block)) return block
    const lines = block.split(/\r?\n/)
    const at = lines.findIndex((l) => l.startsWith('data:'))
    if (at < 0) return block
    try {
      const ev = JSON.parse(lines[at].slice(5).trimStart()) as { type?: string; error?: Record<string, unknown>; response?: { error?: Record<string, unknown> } } & Record<string, unknown>
      const err = ev.type === 'response.failed' ? ev.response?.error : ev.type === 'error' ? (ev.error ?? ev) : undefined
      const code = `${typeof err?.code === 'string' ? err.code : ''} ${typeof err?.type === 'string' ? err.type : ''}`.trim()
      if (!err || !LIMIT_CODE.test(code)) return block
      const plan = typeof err.plan_type === 'string' ? err.plan_type.toLowerCase() : undefined
      const resetsAt = typeof err.resets_at === 'number' ? err.resets_at : typeof err.resets_in_seconds === 'number' ? Date.now() / 1000 + err.resets_in_seconds : undefined
      err.message = limitMessage(def, { notIncluded: /usage_not_included/i.test(code), planLimit: true, ...(plan ? { plan } : {}), ...(resetsAt ? { resetsAt } : {}) })
      lines[at] = `data: ${JSON.stringify(ev)}`
      return lines.join('\n')
    } catch {
      return block
    }
  }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true })
        let m: RegExpExecArray | null
        while ((m = /\r?\n\r?\n/.exec(buffer))) {
          controller.enqueue(encoder.encode(`${rewrite(buffer.slice(0, m.index))}${m[0]}`))
          buffer = buffer.slice(m.index + m[0].length)
        }
      },
      flush(controller) {
        buffer += decoder.decode()
        if (buffer) controller.enqueue(encoder.encode(rewrite(buffer)))
      },
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// Claude OAuth
// ---------------------------------------------------------------------------------------------

/** OAuth tokens are accepted only with Claude Code's identity as the FIRST system block. */
export function adaptClaudeBody(json: Record<string, unknown>): Record<string, unknown> {
  const sys = json.system
  const identity = { type: 'text', text: CLAUDE_CODE_IDENTITY }
  let system: unknown[]
  if (typeof sys === 'string') system = sys.trim() ? [identity, { type: 'text', text: sys }] : [identity]
  else if (Array.isArray(sys)) system = sys.length && (sys[0] as { text?: unknown })?.text === CLAUDE_CODE_IDENTITY ? sys : [identity, ...sys]
  else system = [identity]
  return { ...json, system }
}

function mergeBeta(existing: string | null, add: string[]): string {
  const set = new Set((existing ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  for (const a of add) set.add(a)
  return [...set].join(',')
}

// ---------------------------------------------------------------------------------------------
// Copilot
// ---------------------------------------------------------------------------------------------

/** "agent" when the newest message is not the person's (a tool result / follow-up): Copilot bills premium requests on "user". */
export function copilotInitiator(json: Record<string, unknown> | undefined): 'user' | 'agent' {
  const list = (Array.isArray(json?.messages) ? json!.messages : Array.isArray(json?.input) ? json!.input : []) as Array<Record<string, unknown>>
  const last = list[list.length - 1]
  if (!last) return 'user'
  if (last.type === 'function_call_output' || last.role === 'tool' || last.role === 'assistant') return 'agent'
  if (last.role === 'user' && Array.isArray(last.content) && (last.content as Array<{ type?: string }>).some((p) => p?.type === 'tool_result')) return 'agent'
  return 'user'
}

export function hasImages(json: Record<string, unknown> | undefined): boolean {
  if (!json) return false
  const s = JSON.stringify(json.messages ?? json.input ?? '')
  return /"type":"(image_url|input_image|image)"/.test(s)
}

// ---------------------------------------------------------------------------------------------
// Gemini Code Assist
// ---------------------------------------------------------------------------------------------

/** `.../models/<model>:<method>` -> { model, method }. */
export function parseGeminiUrl(url: string): { model: string; method: string; stream: boolean } | undefined {
  const m = /\/models\/([^/:?]+):([A-Za-z]+)/.exec(url)
  if (!m) return undefined
  return { model: decodeURIComponent(m[1]), method: m[2], stream: m[2] === 'streamGenerateContent' }
}

/** Code Assist wraps every answer as `{response: <Gemini answer>}`; the Gemini SDK expects the inner object. */
export function unwrapCodeAssistSse(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  const flushBlock = (block: string, controller: TransformStreamDefaultController<Uint8Array>): void => {
    const lines = block.split(/\r?\n/)
    const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
    if (!data) return
    let out = data
    try {
      const j = JSON.parse(data) as { response?: unknown }
      if (j && typeof j === 'object' && 'response' in j) out = JSON.stringify(j.response)
    } catch {
      /* pass through */
    }
    controller.enqueue(encoder.encode(`data: ${out}\n\n`))
  }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true })
        let idx: number
        while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx).replace(/^\r?\n\r?\n/, '')
          flushBlock(block, controller)
        }
      },
      flush(controller) {
        buffer += decoder.decode()
        if (buffer.trim()) flushBlock(buffer, controller)
      },
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// the fetch
// ---------------------------------------------------------------------------------------------

export interface SubscriptionFetchOptions {
  def: SubscriptionDef
  ep: Endpoints
  api: SubscriptionApi
  auth: AuthSource
  base?: FetchLike
  /** Called with the non-secret facts of every failed (non-2xx) provider answer: the log's `step=chat` line and the sign-in check's reason. */
  onFailure?: (f: ProviderFailure) => void
}

// SPEED2 (reviewer record, SEC-R55; the team's ruling): two accounts never share a conversation id. For each id the agent loop hands in, this remembers WHICH CONNECTION its last request used: the provider
// plus the account id the sign-in already holds in memory for its own requests (compared only, as a short one-way hash: it is never put into the id, a log or a record). A request whose connection differs from the
// last one's, or whose account is unknown, or that follows a sign-out, gets a NEW RANDOM id (and that one is then kept for its connection). SEC-R57: the id the agent hands in is only a handle for the
// conversation: it never leaves the process, not even on the first request of a conversation or after the conversation was forgotten (a fresh random id is sent then too), so a forgotten conversation used
// under another account cannot be linked to the first. In memory only; past the cap the oldest conversation is forgotten (its next request starts over with a fresh random id: a cache miss, never an error).
export const CONVERSATIONS_CAP = 512
const conversations = new Map<string, { def: string; who: string | undefined; id: string }>()
/** A sign-out of this provider (or a request that finds no sign-in): no conversation keeps its connection; the next request of each gets a new random id. */
export function forgetConversationConnections(defId: string): void {
  for (const c of conversations.values()) if (c.def === defId) c.who = undefined
}
export function conversationId(def: SubscriptionDef, cred: SubscriptionCredential, asked: string): string {
  const who = cred.accountId ? createHash('sha256').update(`${def.id}\u0000${cred.accountId}`).digest('hex').slice(0, 24) : undefined
  const seen = conversations.get(asked)
  const id = seen !== undefined && seen.who !== undefined && who !== undefined && seen.who === who ? seen.id : randomUUID()
  conversations.delete(asked)
  conversations.set(asked, { def: def.id, who, id })
  while (conversations.size > CONVERSATIONS_CAP) {
    const oldest = conversations.keys().next().value
    if (oldest === undefined) break
    conversations.delete(oldest)
  }
  return id
}

type Prepared = { url: string; init: RequestInit; post?: (res: Response) => Promise<Response> | Response }

function prepare(o: SubscriptionFetchOptions, cred: SubscriptionCredential, rawUrl: string, init: RequestInit | undefined): Prepared {
  const headers = new Headers(init?.headers as HeadersInit | undefined)
  headers.delete('x-api-key')
  headers.delete('x-goog-api-key')
  headers.set('Authorization', `Bearer ${cred.access}`)
  const json = bodyJson(init)
  let url = rawUrl
  let body: BodyInit | null | undefined = init?.body
  let post: Prepared['post']

  switch (o.def.id) {
    case 'chatgpt-codex': {
      // Same set as the Codex CLI / pi-mono (buildSSEHeaders): account id, the responses beta, an originator, a session id.
      if (cred.accountId) headers.set('chatgpt-account-id', cred.accountId)
      headers.set('OpenAI-Beta', 'responses=experimental')
      headers.set('originator', CODEX_ORIGINATOR)
      // CACHE1: the ChatGPT-plan backend caches by conversation. The reference clients (pi-mono api/openai-codex-responses.ts buildSSEHeaders / buildRequestBody, MIT) send ONE value per conversation as the
      // session id, the x-client-request-id and the prompt_cache_key (cut to 64 characters). The agent loop hands its own random id in as the OpenAI `promptCacheKey` option; a request without one (the helper
      // requests of `extract`, a connection check) keeps a fresh random id on every call, as before. Nothing here is made from the account, the person, a chat text or the device.
      const asked = json && typeof json.prompt_cache_key === 'string' ? Array.from(json.prompt_cache_key).slice(0, 64).join('') : undefined
      const given = asked && /^[\x21-\x7e]+$/.test(asked) ? conversationId(o.def, cred, asked) : undefined // printable ASCII only (it becomes a header value); renewed when the connection changed (SPEED2)
      const session = given ?? randomUUID()
      if (json && json.prompt_cache_key !== undefined) {
        if (given) json.prompt_cache_key = given
        else delete json.prompt_cache_key // not a usable id: none is sent (the headers then carry a fresh random id, as before)
      }
      headers.set('session_id', session)
      headers.set('x-client-request-id', session)
      if (json && new URL(url).pathname.endsWith('/responses')) {
        const { body: adapted, wantedStream } = adaptCodexBody(json)
        body = JSON.stringify(adapted)
        headers.set('accept', 'text/event-stream')
        headers.set('content-type', 'application/json')
        if (!wantedStream) post = (res) => (res.ok ? sseToFinalJson(res, o.def) : res)
        else post = (res) => (res.ok && res.body ? new Response(limitAwareSse(res.body, o.def), { status: res.status, headers: res.headers }) : res)
      }
      break
    }
    case 'claude': {
      headers.set('anthropic-beta', mergeBeta(headers.get('anthropic-beta'), ['claude-code-20250219', 'oauth-2025-04-20']))
      headers.set('user-agent', `claude-cli/${CLAUDE_CODE_VERSION} (external, cli)`)
      headers.set('x-app', 'cli')
      headers.set('anthropic-dangerous-direct-browser-access', 'true')
      if (json && new URL(url).pathname.endsWith('/messages')) body = JSON.stringify(adaptClaudeBody(json))
      break
    }
    case 'copilot': {
      url = rebase(url, o.ep.api, cred.baseUrl)
      for (const [k, v] of Object.entries(COPILOT_HEADERS)) headers.set(k, v)
      headers.set('X-GitHub-Api-Version', COPILOT_API_VERSION)
      headers.set('Openai-Intent', 'conversation-edits')
      headers.set('X-Initiator', copilotInitiator(json))
      if (hasImages(json)) headers.set('Copilot-Vision-Request', 'true')
      if (json && o.api === 'openai-responses' && json.store !== false) body = JSON.stringify({ ...json, store: false })
      break
    }
    case 'gemini': {
      const g = parseGeminiUrl(url)
      if (g && json) {
        url = `${o.ep.codeAssist}:${g.method}${g.stream ? '?alt=sse' : ''}`
        body = JSON.stringify({ model: g.model, ...(cred.projectId ? { project: cred.projectId } : {}), user_prompt_id: randomUUID(), request: json })
        headers.set('content-type', 'application/json')
        post = async (res) => {
          if (!res.ok) return res
          if (g.stream && res.body) return new Response(unwrapCodeAssistSse(res.body), { status: res.status, headers: res.headers })
          const t = await res.text()
          try {
            const j = JSON.parse(t) as { response?: unknown }
            return jsonResponse(res.status, j && typeof j === 'object' && 'response' in j ? j.response : j)
          } catch {
            return new Response(t, { status: res.status, headers: res.headers })
          }
        }
      }
      break
    }
    default:
      url = rebase(url, o.ep.api, cred.baseUrl)
  }
  return { url, init: { ...init, headers, body }, ...(post ? { post } : {}) }
}

const LIMIT = (status: number): boolean => status === 429

/** QA ONLY (test-overrides.ts subscriptionWireLogFile): the shape of a model request and its status, never its content. */
function wireLog(url: string, init: RequestInit | undefined, status: number): void {
  const file = subscriptionWireLogFile()
  if (!file) return
  try {
    const u = new URL(url)
    const json = bodyJson(init)
    const reasoning = json?.reasoning && typeof json.reasoning === 'object' ? (json.reasoning as Record<string, unknown>) : undefined
    const line = { at: new Date().toISOString(), method: String(init?.method ?? 'GET'), host: u.host, path: u.pathname, status, ...(json ? { fields: Object.keys(json), model: typeof json.model === 'string' ? json.model : undefined, reasoning_effort: typeof reasoning?.effort === 'string' ? reasoning.effort : undefined, service_tier: typeof json.service_tier === 'string' ? json.service_tier : undefined } : {}) }
    appendFileSync(file, `${JSON.stringify(line)}
`)
  } catch {
    /* a QA log is never worth a failed request */
  }
}

/** `HTTP 403, usage_not_included: <the provider's sentence>` (words only). */
export function failureWords(f: ProviderFailure): string {
  const head = [`HTTP ${f.status}`, f.code ?? f.type].filter(Boolean).join(', ')
  return f.message ? `${head}: ${f.message}` : head
}

const isChatgpt = (def: SubscriptionDef): boolean => def.id === 'chatgpt' || def.id === 'chatgpt-codex'

/**
 * The token could not be renewed because the sign-in server could not be reached (a computer that just woke up, Wi-Fi not back yet). That is a dropped connection, not a revoked sign-in: it is raised as the
 * network failure it is (the model call reads it as one and the run tries again), and the person is never told to sign in again for it.
 */
const lostConnection = (error: unknown): boolean => error instanceof SubscriptionError && (error.code === 'network' || error.code === 'timeout')
const connectionError = (error: unknown): TypeError => Object.assign(new TypeError('fetch failed'), { cause: error })
/** The sign-in server answered the renewal with a busy / down answer (5xx, 429, 408): the sign-in is fine, the server is not right now. */
const busyRenewal = (error: unknown): number | undefined =>
  error instanceof SubscriptionError && error.code === 'unknown' && error.diag?.step === 'refresh' && typeof error.diag.status === 'number' && (error.diag.status >= 500 || error.diag.status === 429 || error.diag.status === 408) ? error.diag.status : undefined
const busyResponse = (def: SubscriptionDef, status: number): Response =>
  jsonResponse(status === 408 ? 503 : status, { type: 'error', error: { type: 'api_error', code: status === 408 ? 503 : status, message: `Your ${def.name} sign-in could not be renewed right now (the sign-in server answered HTTP ${status}). This is usually temporary.` } })

export function createSubscriptionFetch(o: SubscriptionFetchOptions): FetchLike {
  const base: FetchLike = o.base ?? ((input, init) => fetch(input, init))
  return async (input, init) => {
    const rawUrl = urlOf(input)
    const once = async (cred: SubscriptionCredential): Promise<{ res: Response; fail?: ProviderFailure }> => {
      const p = prepare(o, cred, rawUrl, init)
      const raw = await base(p.url, p.init)
      wireLog(p.url, p.init, raw.status)
      // USAGE: the plan's own rate-limit headers of a response we already have (no extra request, no body read)
      if (o.def.id === 'chatgpt-codex') noteHeaders(`sub-${o.def.id}`, 'codex', raw.headers, cred.accountId)
      else if (o.def.id === 'claude') noteHeaders(`sub-${o.def.id}`, 'claude-plan', raw.headers, cred.account)
      const res = p.post ? await p.post(raw) : raw
      if (res.ok) return { res }
      const fail = providerFailure(res.status, (await res.clone().text().catch(() => '')).slice(0, 8000))
      o.onFailure?.(fail)
      return { res, fail }
    }
    let cred: SubscriptionCredential
    try {
      cred = await o.auth.get()
    } catch (error) {
      if (lostConnection(error)) throw connectionError(error)
      const busy = busyRenewal(error)
      if (busy !== undefined) return busyResponse(o.def, busy)
      forgetConversationConnections(o.def.id) // SPEED2: signed out in between: no conversation keeps its id
      return signedOutResponse(o.def, error)
    }
    let { res, fail } = await once(cred)
    if (res.status === 401) {
      await res.body?.cancel().catch(() => undefined)
      try {
        cred = await o.auth.get({ force: true, stale: cred.access })
      } catch (error) {
        if (lostConnection(error)) throw connectionError(error)
        const busy = busyRenewal(error)
        if (busy !== undefined) return busyResponse(o.def, busy)
        forgetConversationConnections(o.def.id)
        return signedOutResponse(o.def, error)
      }
      ;({ res, fail } = await once(cred))
      if (res.status === 401) {
        await res.body?.cancel().catch(() => undefined)
        forgetConversationConnections(o.def.id)
        return signedOutResponse(o.def, undefined, fail ? failureWords(fail) : undefined)
      }
    }
    if (LIMIT(res.status)) return limitResponse(o.def, res)
    // A ChatGPT 403 is the service (or its web protection) refusing THIS request, not a bad key: say what it said, and point at signing in again.
    if (res.status === 403 && isChatgpt(o.def)) {
      await res.body?.cancel().catch(() => undefined)
      return jsonResponse(403, { type: 'error', error: { type: 'permission_error', code: 403, status: 'PERMISSION_DENIED', message: `${o.def.name} refused this request (${fail ? failureWords(fail) : 'HTTP 403'}). If it keeps happening, sign in again in Settings > Model.` } })
    }
    // The Codex backend words its refusals as {"detail": "..."}: hand the SDK the shape it reads, so the sentence reaches the chat.
    if (!res.ok && o.def.id === 'chatgpt-codex' && res.status >= 400 && res.status < 500 && fail?.message) {
      await res.body?.cancel().catch(() => undefined)
      return jsonResponse(res.status, { error: { message: fail.message, type: fail.type ?? 'invalid_request_error', ...(fail.code ? { code: fail.code } : {}) } })
    }
    return res
  }
}
