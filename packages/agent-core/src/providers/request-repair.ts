// SPDX-License-Identifier: AGPL-3.0-or-later
// HERMES-DATA. Repairs of ONE refused model request, taken from the recoveries of Hermes Agent (https://github.com/NousResearch/hermes-agent, MIT, Copyright (c) 2025 Nous Research):
// agent/turn_recovery.py `recover_after_classification` / `_recover_format_errors` / `_clamp_to_affordable_budget`, with the provider's words read by the classifier of
// providers/failure-classifier.ts (whose patterns are the generated Hermes tables).
//
// WHAT A REPAIR IS. The provider answered 400 / 402 / 422 to a request and said which part of it it will not take. We send the SAME request once more with that ONE part changed:
//   drop_param      a sampling-style setting the model does not know (temperature, top_p, ...) is left out; max_tokens <-> max_completion_tokens is renamed
//   clamp_output    the reply limit is lowered to what the provider says it can give (or the credit can pay for); never raised
//   merge_roles     two user messages in a row are joined into one (a strict chat template refuses the pair); the text is kept whole
//   strip_schema    a local engine that cannot read `pattern` / `format` in the tool descriptions gets them without those two words (our own tool validation is unchanged)
// WHAT IT CAN NEVER DO. The refused request never reached a model, so no tool ran for it; the repeat carries the same messages, so no tool call is made twice. A repair never adds or
// removes a message, a tool, a tool choice or a system line, never touches a tool call or a tool result, never raises a limit, and happens at most once per request. Anything else the
// provider refuses is the person's card (failure-decisions.ts). A repair is learned per model for the session, so the next request does not fail first.
import { classifyFailure, parseAvailableOutputTokens } from './failure-classifier'

type Json = Record<string, unknown>
const isJson = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)

export type RepairKind = 'drop_param' | 'clamp_output' | 'merge_roles' | 'strip_schema'

/** Settings that only tune HOW the model writes. Leaving one out changes nothing the model may do. Never the messages, the tools, the tool choice, the model, or a safety / response-format setting. */
export const DROPPABLE_PARAMS: ReadonlySet<string> = new Set([
  'temperature',
  'top_p',
  'top_k',
  'min_p',
  'presence_penalty',
  'frequency_penalty',
  'repetition_penalty',
  'seed',
  'stop',
  'logit_bias',
  'logprobs',
  'top_logprobs',
  'n',
  'user',
  'store',
  'metadata',
  'prediction',
  'parallel_tool_calls',
  'stream_options',
])

const OUTPUT_KEYS = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'] as const

interface Learned {
  drop: Set<string>
  maxOut?: number
  merge?: boolean
  strip?: boolean
}
const learned = new Map<string, Learned>()
const MAX_LEARNED = 200

export function resetRequestRepairs(): void {
  learned.clear()
}

const keyOf = (kind: string, model: string): string => `${kind}|${model}`

export interface RepairPlan {
  kind: RepairKind
  body: Json
  /** What to remember for the next request to this model. */
  learn: Partial<Learned> & { dropParam?: string }
  /** For logs and tests: the one thing that changed (a setting name or a number). Never text of the conversation. */
  detail: string
}

/** The parameter a refusal names: the body's `param`, else "unsupported parameter: 'x'" / "'x' is not supported". */
function namedParam(text: string, answer: unknown): string | undefined {
  const err = isJson(answer) && isJson(answer.error) ? answer.error : isJson(answer) ? answer : undefined
  const p = err?.param
  if (typeof p === 'string' && /^[a-z_]+$/i.test(p)) return p
  const m =
    /(?:unsupported|unknown|unrecognized|invalid)\s+(?:request\s+)?(?:parameter|argument|field)s?\s*[:=]?\s*['"`]?([a-z_]+)['"`]?/i.exec(text) ??
    /['"`]([a-z_]+)['"`]\s+(?:is\s+)?(?:not supported|unsupported|not allowed|is deprecated)/i.exec(text) ??
    /does(?:n't| not) support (?:the )?(?:['"`])?([a-z_]+)(?:['"`])?\s*(?:field|parameter)/i.exec(text)
  return m?.[1]?.toLowerCase()
}

function currentCap(body: Json): number | undefined {
  for (const k of OUTPUT_KEYS) if (typeof body[k] === 'number') return body[k] as number
  const gen = body.generationConfig
  if (isJson(gen) && typeof gen.maxOutputTokens === 'number') return gen.maxOutputTokens
  return undefined
}

function withCap(body: Json, cap: number): Json {
  const out: Json = { ...body }
  for (const k of OUTPUT_KEYS) if (typeof out[k] === 'number') out[k] = Math.min(out[k] as number, cap)
  const gen = out.generationConfig
  if (isJson(gen) && typeof gen.maxOutputTokens === 'number') out.generationConfig = { ...gen, maxOutputTokens: Math.min(gen.maxOutputTokens, cap) }
  return out
}

/** Two user messages in a row become one (text kept whole, in order). Roles other than `user`, tool calls and tool results are never merged or moved. */
export function mergeAdjacentUserMessages(messages: unknown[]): { messages: unknown[]; merged: number } {
  const out: unknown[] = []
  let merged = 0
  for (const m of messages) {
    const prev = out[out.length - 1]
    if (isJson(m) && isJson(prev) && m.role === 'user' && prev.role === 'user' && !('tool_call_id' in m) && !('tool_call_id' in prev)) {
      const a = prev.content
      const b = m.content
      let joined: unknown
      if (typeof a === 'string' && typeof b === 'string') joined = `${a}\n\n${b}`
      else if (Array.isArray(a) && Array.isArray(b)) joined = [...a, ...b]
      else if (typeof a === 'string' && Array.isArray(b)) joined = [{ type: 'text', text: a }, ...b]
      else if (Array.isArray(a) && typeof b === 'string') joined = [...a, { type: 'text', text: b }]
      if (joined !== undefined) {
        out[out.length - 1] = { ...prev, content: joined }
        merged++
        continue
      }
    }
    out.push(m)
  }
  return { messages: out, merged }
}

function stripKeywords(node: unknown, counter: { n: number }): unknown {
  if (Array.isArray(node)) return node.map((x) => stripKeywords(x, counter))
  if (!isJson(node)) return node
  const out: Json = {}
  for (const [k, v] of Object.entries(node)) {
    // `pattern` / `format` are schema KEYWORDS only when their value is a string; a property that happens to be NAMED "pattern" holds an object schema and stays
    if ((k === 'pattern' || k === 'format') && typeof v === 'string') {
      counter.n++
      continue
    }
    out[k] = stripKeywords(v, counter)
  }
  return out
}

/** The tool descriptions without the `pattern` / `format` keywords. Names, descriptions, required lists and the tool list itself are untouched. */
export function stripSchemaKeywords(body: Json): { body: Json; stripped: number } {
  const counter = { n: 0 }
  if (!Array.isArray(body.tools)) return { body, stripped: 0 }
  const tools = body.tools.map((t) => {
    if (!isJson(t)) return t
    const out: Json = { ...t }
    const fn = t.function
    if (isJson(fn) && fn.parameters !== undefined) out.function = { ...fn, parameters: stripKeywords(fn.parameters, counter) }
    if (t.input_schema !== undefined) out.input_schema = stripKeywords(t.input_schema, counter)
    if (t.parameters !== undefined) out.parameters = stripKeywords(t.parameters, counter)
    return out
  })
  return { body: { ...body, tools }, stripped: counter.n }
}

/**
 * The one repair for a refused request, or undefined. `status` and `answerText` are what the provider sent back; `request` is the JSON body that was refused.
 * Pure: nothing is sent here.
 */
export function planRepair(status: number, answerText: string, request: Json): RepairPlan | undefined {
  let answer: unknown
  try {
    answer = JSON.parse(answerText)
  } catch {
    answer = undefined
  }
  const text = answerText.slice(0, 4000)
  const verdict = classifyFailure({ message: text, status, ...(answer !== undefined ? { body: answer } : {}) })
  const lower = text.toLowerCase()

  // (1) the reply limit: "max_tokens too large" / "can only afford N" -> lower it to what the provider says is available (a credit-limited answer keeps a 64 token margin)
  const cap = currentCap(request)
  const outputish = /max_tokens|max_completion_tokens|max_output_tokens|output tokens|completion tokens/.test(lower)
  if (cap !== undefined && outputish) {
    const afford = /can only afford\s+([\d,]+)/.exec(lower)
    const available = afford ? Number(afford[1]!.replace(/,/g, '')) - 64 : parseAvailableOutputTokens(text)
    if (available !== undefined && Number.isFinite(available) && available >= 1 && available < cap) {
      return { kind: 'clamp_output', body: withCap(request, available), learn: { maxOut: available }, detail: `max output ${cap} -> ${available}` }
    }
  }

  // (2) a strict chat template: two user messages in a row
  if (verdict.reason === 'role_alternation' && Array.isArray(request.messages)) {
    const { messages, merged } = mergeAdjacentUserMessages(request.messages)
    if (merged > 0) return { kind: 'merge_roles', body: { ...request, messages }, learn: { merge: true }, detail: `merged ${merged}` }
  }

  // (3) a local engine that cannot read regex / format keywords in the tool descriptions
  if (verdict.reason === 'grammar_pattern') {
    const { body, stripped } = stripSchemaKeywords(request)
    if (stripped > 0) return { kind: 'strip_schema', body, learn: { strip: true }, detail: `stripped ${stripped}` }
  }

  // (4) a setting the model does not know
  if (verdict.reason === 'format_error' || verdict.reason === 'reasoning_mandatory') {
    const param = namedParam(text, answer)
    if (param === 'max_tokens' && lower.includes('max_completion_tokens') && typeof request.max_tokens === 'number') {
      const { max_tokens, ...rest } = request
      return { kind: 'drop_param', body: { ...rest, max_completion_tokens: max_tokens }, learn: { dropParam: 'max_tokens' }, detail: 'max_tokens -> max_completion_tokens' }
    }
    if (param === 'max_completion_tokens' && lower.includes('max_tokens') && typeof request.max_completion_tokens === 'number') {
      const { max_completion_tokens, ...rest } = request
      return { kind: 'drop_param', body: { ...rest, max_tokens: max_completion_tokens }, learn: { dropParam: 'max_completion_tokens' }, detail: 'max_completion_tokens -> max_tokens' }
    }
    if (param && DROPPABLE_PARAMS.has(param) && param in request) {
      const { [param]: _gone, ...rest } = request
      return { kind: 'drop_param', body: rest, learn: { dropParam: param }, detail: `dropped ${param}` }
    }
  }
  return undefined
}

function applyLearned(body: Json, l: Learned | undefined): { body: Json; changed: boolean } {
  if (!l) return { body, changed: false }
  let out = body
  let changed = false
  for (const p of l.drop) {
    if (p === 'max_tokens' && typeof out.max_tokens === 'number' && typeof out.max_completion_tokens !== 'number') {
      const { max_tokens, ...rest } = out
      out = { ...rest, max_completion_tokens: max_tokens }
      changed = true
    } else if (p === 'max_completion_tokens' && typeof out.max_completion_tokens === 'number' && typeof out.max_tokens !== 'number') {
      const { max_completion_tokens, ...rest } = out
      out = { ...rest, max_tokens: max_completion_tokens }
      changed = true
    } else if (p in out && DROPPABLE_PARAMS.has(p)) {
      const { [p]: _gone, ...rest } = out
      out = rest
      changed = true
    }
  }
  if (l.maxOut !== undefined) {
    const c = currentCap(out)
    if (c !== undefined && c > l.maxOut) {
      out = withCap(out, l.maxOut)
      changed = true
    }
  }
  if (l.merge && Array.isArray(out.messages)) {
    const r = mergeAdjacentUserMessages(out.messages)
    if (r.merged > 0) {
      out = { ...out, messages: r.messages }
      changed = true
    }
  }
  if (l.strip) {
    const r = stripSchemaKeywords(out)
    if (r.stripped > 0) {
      out = r.body
      changed = true
    }
  }
  return { body: out, changed }
}

function remember(key: string, plan: RepairPlan): void {
  const l = learned.get(key) ?? { drop: new Set<string>() }
  if (plan.learn.dropParam) l.drop.add(plan.learn.dropParam)
  if (plan.learn.maxOut !== undefined) l.maxOut = l.maxOut === undefined ? plan.learn.maxOut : Math.min(l.maxOut, plan.learn.maxOut)
  if (plan.learn.merge) l.merge = true
  if (plan.learn.strip) l.strip = true
  if (!learned.has(key) && learned.size >= MAX_LEARNED) learned.delete(learned.keys().next().value as string)
  learned.set(key, l)
}

function parse(body: unknown): Json | undefined {
  if (typeof body !== 'string' || body.length > 4_000_000) return undefined
  try {
    const v = JSON.parse(body) as unknown
    return isJson(v) ? v : undefined
  } catch {
    return undefined
  }
}

export interface RequestRepairOptions {
  kind: string
  model: string
  /** Called after a repaired request was accepted (logs, tests). Never receives conversation text. */
  onRepaired?: (n: { model: string; repair: RepairKind; detail: string }) => void
}

/** `fetch` that repeats a refused request once with the one repair above, and applies what it learned to the later requests of that model. Any other answer passes through untouched. */
export function requestRepairFetch(base: typeof fetch, o: RequestRepairOptions): typeof fetch {
  const key = keyOf(o.kind, o.model)
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const original = parse(init?.body)
    let first = init
    let sent = original
    if (original) {
      const pre = applyLearned(original, learned.get(key))
      if (pre.changed) {
        sent = pre.body
        first = { ...init, body: JSON.stringify(pre.body) }
      }
    }
    const res = await base(input, first)
    if (!sent || (res.status !== 400 && res.status !== 402 && res.status !== 422 && res.status !== 429)) return res
    const text = await res
      .clone()
      .text()
      .catch(() => '')
    if (!text) return res
    const plan = planRepair(res.status, text, sent)
    if (!plan) return res
    await res.body?.cancel().catch(() => undefined)
    const again = await base(input, { ...init, body: JSON.stringify(plan.body) })
    if (again.ok) {
      remember(key, plan)
      try {
        o.onRepaired?.({ model: o.model, repair: plan.kind, detail: plan.detail })
      } catch {
        /* a notice is never worth a failed request */
      }
    }
    return again
  }) as typeof fetch
}
