// SPDX-License-Identifier: AGPL-3.0-only
// Scripted language model for deterministic QA runs (no network, no key).
//
// Enable from Electron main (or any process) with:
//     ACIRA_AGENT_MOCK_MODEL=C:\path\to\script.json
// createLanguageModel() then returns this model for every provider kind, so the real panel, loop,
// dispatcher and tools run end to end against a canned "model".
//
// SCRIPT FORMAT (JSON). Each model call (one loop step, or one generateStructured call) consumes
// the next step; a model instance keeps its own position, so build a new model per run.
//
//   {
//     "version": 1,
//     "steps": [                                  // the "actor" script (default role)
//       { "text": "Looking that up.", "toolCalls": [ { "name": "snapshot", "args": {} } ] },
//       { "toolCalls": [ { "name": "act", "args": { "action": "click", "ref": "e3" }, "id": "c2" } ],
//         "usage": { "input": 1200, "output": 40 } },
//       { "text": "Done. The price is $12." }
//     ],
//     "roles": {                                  // optional per-role scripts; "actor" falls back to "steps"
//       "investigator": { "steps": [ { "json": { "verdict": "benign", "reason": "matches the user's goal" } } ] }
//     },
//     "fallbackText": "Mock script finished."     // emitted when the steps run out (default shown)
//   }
//
// STEP FIELDS (all optional):
//   text        string     streamed as text deltas (~16 chars each)
//   reasoning   string     streamed as a reasoning block before the text
//   toolCalls   [{name, args?, id?, rawInput?}]  tool calls the "model" makes (args is a JSON value, default {};
//               rawInput is emitted verbatim instead, to script malformed calls)
//   json        any        shorthand for generateStructured: emitted as the text JSON.stringify(json)
//   usage       {input?, output?, cacheRead?, cacheWrite?}  reported token usage (default 10 / 5); input is the TOTAL incl. cache
//   delayMs     number     pause between stream chunks (lets QA click Stop mid-stream)
//   hang        true       emit the text, then never finish; only an abort ends the call
//   error       string     fail the call with an upstream-style error (message is redacted by chat-error)
//   statusCode  number     HTTP status for `error` (default 500; 401 -> auth card, 429 -> rate limit)
//   retryAfterSeconds number  Retry-After header for `error` (429)
//   streamError string     fail inside the stream (after any text), not at call time
//
// A step with toolCalls finishes with finishReason "tool-calls" (the loop continues); otherwise "stop".

import { APICallError } from '@ai-sdk/provider'
import { simulateReadableStream, type LanguageModel } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { readFileSync } from 'node:fs'
import type { ModelRole } from '../contracts'

export interface MockToolCall {
  name: string
  args?: unknown
  id?: string
  /**
   * Emit this string verbatim as the call's input instead of JSON.stringify(args). Lets tests/QA script MALFORMED tool
   * calls the way small local models produce them ("{'tab': 't1',}", fenced JSON, "t1" instead of an object, ...).
   */
  rawInput?: string
}

export interface MockStep {
  text?: string
  reasoning?: string
  toolCalls?: MockToolCall[]
  json?: unknown
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
  delayMs?: number
  hang?: boolean
  error?: string
  statusCode?: number
  /** With `error`: send a Retry-After header of this many seconds (a 429 the fallback chain can wait out). */
  retryAfterSeconds?: number
  /**
   * Fail INSIDE the stream (an `error` part) instead of at call time, after any `text` was streamed. Lets QA/tests script
   * a failure before the first token (fallback allowed) or after it (not).
   */
  streamError?: string
  /** review O3: the provider's finish reason for this step (default tool-calls / stop): 'content-filter' (the model declined) or 'length' (the reply was cut off at the output limit). */
  finishReason?: 'content-filter' | 'length' | 'stop' | 'tool-calls'
}

export interface MockScript {
  version?: number
  steps?: MockStep[]
  roles?: Partial<Record<ModelRole, { steps: MockStep[] }>>
  fallbackText?: string
}

export const MOCK_MODEL_ENV = 'ACIRA_AGENT_MOCK_MODEL'
const DEFAULT_FALLBACK = 'Mock script finished.'

const usageOf = (u?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }) => {
  const input = u?.input ?? 10
  const output = u?.output ?? 5
  const cacheRead = u?.cacheRead
  const cacheWrite = u?.cacheWrite
  return {
    inputTokens: { total: input, noCache: input - (cacheRead ?? 0) - (cacheWrite ?? 0), cacheRead, cacheWrite },
    outputTokens: { total: output, text: output, reasoning: undefined },
  }
}

function chunkText(text: string, size = 16): string[] {
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out.length > 0 ? out : ['']
}

/** Validates a parsed script; throws a descriptive Error for a malformed one (QA wants loud failures). */
export function parseMockScript(value: unknown): MockScript {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('mock script must be a JSON object')
  const s = value as MockScript
  const check = (steps: unknown, where: string) => {
    if (!Array.isArray(steps)) throw new Error(`mock script: ${where} must be an array`)
    steps.forEach((st, i) => {
      if (typeof st !== 'object' || st === null) throw new Error(`mock script: ${where}[${i}] must be an object`)
      const tc = (st as MockStep).toolCalls
      if (tc !== undefined) {
        if (!Array.isArray(tc)) throw new Error(`mock script: ${where}[${i}].toolCalls must be an array`)
        for (const c of tc) if (!c || typeof c.name !== 'string' || !c.name) throw new Error(`mock script: ${where}[${i}].toolCalls[].name is required`)
      }
    })
  }
  if (s.steps !== undefined) check(s.steps, 'steps')
  for (const [role, r] of Object.entries(s.roles ?? {})) check(r?.steps, `roles.${role}.steps`)
  if (s.steps === undefined && !s.roles) throw new Error('mock script needs "steps" or "roles"')
  return s
}

export function loadMockScript(file: string): MockScript {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`${MOCK_MODEL_ENV}: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return parseMockScript(JSON.parse(raw))
  } catch (error) {
    throw new Error(`${MOCK_MODEL_ENV}: ${file} is not a valid mock script: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export interface ScriptedModel {
  model: LanguageModel
  /** Every call options object the model received (prompt, tools, toolChoice, abortSignal, ...). */
  calls: Array<Record<string, any>>
  readonly callCount: number
}

/** Builds a scripted model for one role. `steps` may be given directly or taken from a script. */
export function createScriptedModel(script: MockScript | MockStep[], role: ModelRole = 'actor'): ScriptedModel {
  const parsed: MockScript = Array.isArray(script) ? { steps: script } : script
  const steps = parsed.roles?.[role]?.steps ?? parsed.steps ?? []
  const fallbackText = parsed.fallbackText ?? DEFAULT_FALLBACK
  const calls: Array<Record<string, any>> = []
  let n = 0

  const nextStep = (): MockStep => {
    const step = steps[n] ?? { text: fallbackText }
    n++
    return step
  }

  const failWith = (step: MockStep): never => {
    throw new APICallError({
      message: step.error ?? 'mock error',
      url: 'mock://model',
      requestBodyValues: {},
      statusCode: step.statusCode ?? 500,
      responseBody: JSON.stringify({ error: { message: step.error } }),
      ...(step.retryAfterSeconds !== undefined ? { responseHeaders: { 'retry-after': String(step.retryAfterSeconds) } } : {}),
      // Scripted failures are deterministic: never retried by the SDK (would eat script steps).
      isRetryable: false,
    })
  }

  const model = new MockLanguageModelV4({
    doGenerate: async (options: any) => {
      calls.push(options)
      const step = nextStep()
      if (step.error !== undefined) failWith(step)
      const content: any[] = []
      const text = step.json !== undefined ? JSON.stringify(step.json) : step.text
      if (step.reasoning) content.push({ type: 'reasoning', text: step.reasoning })
      if (text !== undefined) content.push({ type: 'text', text })
      for (const [i, c] of (step.toolCalls ?? []).entries()) {
        content.push({ type: 'tool-call', toolCallId: c.id ?? `mock_${n}_${i}`, toolName: c.name, input: c.rawInput ?? JSON.stringify(c.args ?? {}) })
      }
      return {
        content,
        finishReason: { unified: step.finishReason ?? (step.toolCalls?.length ? 'tool-calls' : 'stop'), raw: undefined },
        usage: usageOf(step.usage),
        warnings: [],
      } as any
    },

    doStream: async (options: any) => {
      calls.push(options)
      const step = nextStep()
      if (step.error !== undefined) failWith(step)
      const id = n
      const text = step.json !== undefined ? JSON.stringify(step.json) : step.text
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }]
      if (step.reasoning) {
        chunks.push({ type: 'reasoning-start', id: `r${id}` })
        for (const part of chunkText(step.reasoning)) chunks.push({ type: 'reasoning-delta', id: `r${id}`, delta: part })
        chunks.push({ type: 'reasoning-end', id: `r${id}` })
      }
      if (text !== undefined) {
        chunks.push({ type: 'text-start', id: `t${id}` })
        for (const part of chunkText(text)) chunks.push({ type: 'text-delta', id: `t${id}`, delta: part })
        chunks.push({ type: 'text-end', id: `t${id}` })
      }
      const finish = {
        type: 'finish',
        finishReason: { unified: step.finishReason ?? (step.toolCalls?.length ? 'tool-calls' : 'stop'), raw: undefined },
        usage: usageOf(step.usage),
      }
      const toolChunks = (step.toolCalls ?? []).map((c, i) => ({
        type: 'tool-call',
        toolCallId: c.id ?? `mock_${id}_${i}`,
        toolName: c.name,
        input: c.rawInput ?? JSON.stringify(c.args ?? {}),
      }))

      if (step.streamError !== undefined) {
        const err = new APICallError({ message: step.streamError, url: 'mock://model', requestBodyValues: {}, statusCode: step.statusCode ?? 500, isRetryable: false })
        return { stream: simulateReadableStream({ chunks: [...chunks, { type: 'error', error: err }], chunkDelayInMs: null, initialDelayInMs: null }) } as any
      }

      if (!step.hang && !step.delayMs) {
        return { stream: simulateReadableStream({ chunks: [...chunks, ...toolChunks, finish], chunkDelayInMs: null, initialDelayInMs: null }) } as any
      }

      // Slow or hanging stream: paced emission that stops cleanly on cancel/abort.
      const delay = step.delayMs ?? 5
      let cancelled = false
      const all = step.hang ? chunks : [...chunks, ...toolChunks, finish]
      const stream = new ReadableStream<any>({
        async start(controller) {
          for (const c of all) {
            if (cancelled) return
            controller.enqueue(c)
            await new Promise((r) => setTimeout(r, delay))
          }
          if (!step.hang) {
            controller.close()
            return
          }
          const signal: AbortSignal | undefined = options.abortSignal
          await new Promise<void>((resolve) => {
            if (!signal || signal.aborted) return resolve()
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
          if (!cancelled) {
            try {
              controller.error(new DOMException('aborted', 'AbortError'))
            } catch {
              /* already closed */
            }
          }
        },
        cancel() {
          cancelled = true
        },
      })
      return { stream } as any
    },
  })

  return { model: model as unknown as LanguageModel, calls, get callCount() { return n } }
}

/** If ACIRA_AGENT_MOCK_MODEL is set, returns a scripted model for `role`; otherwise undefined. */
export function mockModelFromEnv(env: Record<string, string | undefined> = process.env, role: ModelRole = 'actor'): LanguageModel | undefined {
  const file = env[MOCK_MODEL_ENV]?.trim()
  if (!file) return undefined
  return createScriptedModel(loadMockScript(file), role).model
}
