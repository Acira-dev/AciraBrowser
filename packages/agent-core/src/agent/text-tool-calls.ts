// SPDX-License-Identifier: AGPL-3.0-only
// Some local models (qwen3, hermes/llama3 derivatives, mistral) answer a function-calling request with the call written
// AS TEXT instead of a structured tool call when the server's chat template does not translate it. This middleware
// converts such text into real tool calls so the loop keeps working:
//
//   <tool_call>{"name":"snapshot","arguments":{}}</tool_call>          (qwen / hermes)
//   [TOOL_CALLS][{"name":"act","arguments":{...}}]                      (mistral)
//   <|python_tag|>{"name":"read","parameters":{...}}                    (llama 3.x)
//   <function=read>{"format":"text"}</function>                         (llama 3.1)
//   ```json {"name":"grep","arguments":{...}} ```  /  a bare JSON object or array
//
// Safety rules (this is a convenience for weak models, never a way to execute arbitrary text):
//  - only when the request actually offered tools (a wrap-up step with no tools is left alone);
//  - only when the model produced NO structured tool call in that response;
//  - the name must map to an AVAILABLE tool (so a JSON answer like {"name":"Paris"} is not a call);
//  - only when the response BEGINS with one of the formats above (a normal prose answer is streamed untouched);
//    streaming is buffered only in that case.
// The converted call then goes through the same dispatch gate as any other call.

import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { LanguageModelMiddleware } from 'ai'
import { normalizeToolName, parseLooseJson } from './repair'

export interface TextToolCall {
  name: string
  input: string
}

const NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'function_name', 'action']
const ARG_KEYS = ['arguments', 'parameters', 'args', 'input', 'params']

function fromObject(obj: any, available: ReadonlyArray<string>): TextToolCall | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  // OpenAI style {"type":"function","function":{"name":..,"arguments":..}}
  if (obj.function && typeof obj.function === 'object') return fromObject(obj.function, available)
  const nameKey = NAME_KEYS.find((k) => typeof obj[k] === 'string')
  if (!nameKey) return undefined
  const norm = normalizeToolName(obj[nameKey], available)
  if (!norm) return undefined
  const argKey = ARG_KEYS.find((k) => obj[k] !== undefined)
  // EXEC5b item 2: arguments written as text that do not parse (cut off) make NO call: never run it with empty arguments
  const parsedArgs = argKey ? parseLooseJson(obj[argKey]) : {}
  if (parsedArgs === undefined) return undefined
  const args = parsedArgs
  return { name: obj[nameKey], input: JSON.stringify(args) }
}

function fromJsonText(text: string, available: ReadonlyArray<string>): TextToolCall[] {
  const parsed = parseLooseJson(text)
  if (parsed === undefined) return []
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const calls: TextToolCall[] = []
  for (const it of items) {
    const c = fromObject(it, available)
    if (c) calls.push(c)
  }
  return calls
}

/** Extracts tool calls written as text. Returns [] when the text is an ordinary answer. */
export function extractTextToolCalls(text: string, available: ReadonlyArray<string>): TextToolCall[] {
  const t = text.trim()
  if (!t) return []
  const calls: TextToolCall[] = []

  // <tool_call>...</tool_call> (possibly several)
  const tagRe = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/gi
  for (const m of t.matchAll(tagRe)) calls.push(...fromJsonText(m[1], available))
  if (calls.length > 0) return calls

  // <function=name>{...}</function>
  const fnRe = /<function=([\w.\-]+)>\s*([\s\S]*?)\s*(?:<\/function>|$)/gi
  for (const m of t.matchAll(fnRe)) {
    const norm = normalizeToolName(m[1], available)
    if (!norm) continue
    // EXEC5b item 2: a body that does not parse (cut off) is no call; an empty body is a call with no arguments
    const body = parseLooseJson(m[2])
    if (body !== undefined) calls.push({ name: m[1], input: JSON.stringify(body) })
  }
  if (calls.length > 0) return calls

  // [TOOL_CALLS] [...]   |   <|python_tag|> {...}
  const marker = t.match(/^(?:\[TOOL_CALLS\]|<\|python_tag\|>)\s*([\s\S]*)$/i)
  if (marker) return fromJsonText(marker[1].replace(/<\|eom_id\|>|<\|eot_id\|>/g, ''), available)

  // fenced JSON or a bare JSON object/array that is the WHOLE response
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/i)
  if (fenced) return fromJsonText(fenced[1], available)
  if (/^[{[]/.test(t)) return fromJsonText(t, available)
  return []
}

/** True if the response, judging by its first characters, might be a text tool call (decides whether to buffer). */
function looksLikeToolCallStart(head: string): boolean {
  return /^(?:[{[]|<tool_call|<function=|<\|python_tag\|>|\[TOOL_CALLS\]|```)/i.test(head.trimStart())
}

let counter = 0
const callId = () => `text_call_${Date.now().toString(36)}_${counter++}`

export function textToolCallMiddleware(available: ReadonlyArray<string>): LanguageModelMiddleware {
  return {
    wrapGenerate: async ({ doGenerate, params }) => {
      const result = await doGenerate()
      if (!params.tools || params.tools.length === 0) return result
      const content = result.content as Array<{ type: string; text?: string }>
      if (content.some((c) => c.type === 'tool-call')) return result
      const text = content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('')
      if (!looksLikeToolCallStart(text)) return result
      const calls = extractTextToolCalls(text, available)
      if (calls.length === 0) return result
      return {
        ...result,
        content: [
          ...content.filter((c) => c.type !== 'text'),
          ...calls.map((c) => ({ type: 'tool-call' as const, toolCallId: callId(), toolName: c.name, input: c.input })),
        ] as typeof result.content,
        finishReason: { ...result.finishReason, unified: 'tool-calls' as const },
      }
    },

    wrapStream: async ({ doStream, params }) => {
      const out = await doStream()
      if (!params.tools || params.tools.length === 0) return out

      let buffering: boolean | undefined
      let text = ''
      let sawToolCall = false
      const held: LanguageModelV4StreamPart[] = []

      const transform = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(part, controller) {
          switch (part.type) {
            case 'tool-call':
            case 'tool-input-start':
            case 'tool-input-delta':
            case 'tool-input-end':
              sawToolCall = true
              if (buffering) {
                for (const h of held.splice(0)) controller.enqueue(h)
                buffering = false
              }
              controller.enqueue(part)
              return
            case 'text-start':
            case 'text-delta':
            case 'text-end': {
              if (part.type === 'text-delta') text += part.delta
              if (buffering === undefined) {
                if (part.type === 'text-delta' && text.trim().length > 0) buffering = looksLikeToolCallStart(text)
                if (buffering === false) {
                  for (const h of held.splice(0)) controller.enqueue(h)
                  controller.enqueue(part)
                  return
                }
                held.push(part)
                return
              }
              if (buffering) held.push(part)
              else controller.enqueue(part)
              return
            }
            case 'finish': {
              if (buffering && !sawToolCall) {
                const calls = extractTextToolCalls(text, available)
                if (calls.length > 0) {
                  for (const c of calls) {
                    controller.enqueue({ type: 'tool-call', toolCallId: callId(), toolName: c.name, input: c.input })
                  }
                  held.length = 0
                  controller.enqueue({ ...part, finishReason: { ...part.finishReason, unified: 'tool-calls' } })
                  return
                }
              }
              for (const h of held.splice(0)) controller.enqueue(h)
              controller.enqueue(part)
              return
            }
            default:
              controller.enqueue(part)
          }
        },
        flush(controller) {
          for (const h of held.splice(0)) controller.enqueue(h)
        },
      })
      return { ...out, stream: out.stream.pipeThrough(transform) }
    },
  }
}
