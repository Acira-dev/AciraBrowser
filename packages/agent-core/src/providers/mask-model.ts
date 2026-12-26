// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 4, the model boundary: EVERY model Acira builds for a model that is NOT on this computer is wrapped here (providers/factory.ts `createLanguageModel` is the only place a model object is made,
// and it calls `maskModel`). On the way IN every text of the prompt (system, the person's words, earlier answers, tool calls and tool results) passes the masker: cards, IBANs, identifiers, keys and the
// administrator's patterns become placeholders such as "[card 1]". On the way OUT the placeholders in the model's text and in its tool calls become the real values again, for the person to read and for the tool to
// use (the rule lattice then asks before a value goes to a site it was not read from: policy/managed-floor.ts). The next prompt is masked again, so the model never holds the real values.
// Not covered, and said so in docs/agent/ENTERPRISE_CONTROLS.md: images (a screenshot is not text), and models on this computer (nothing leaves it).

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { activeMasker, type Masker } from '../enterprise/masker'

export interface MaskModelOptions {
  /** False for a model on this computer: returned as it is. */
  cloud: boolean
  /** The masker to use now (default: the process-wide one). Asked at call time, so a policy change takes effect on the next call. */
  masker?: () => Masker | undefined
}

type Json = unknown
function deep(value: Json, f: (s: string) => string): Json {
  if (typeof value === 'string') return f(value)
  if (Array.isArray(value)) { let changed = false; const out = value.map((v) => { const n = deep(v, f); if (n !== v) changed = true; return n }); return changed ? out : value }
  if (value && typeof value === 'object') {
    let changed = false
    const out: Record<string, Json> = {}
    for (const [k, v] of Object.entries(value as Record<string, Json>)) { const n = deep(v, f); if (n !== v) changed = true; out[k] = n }
    return changed ? out : value
  }
  return value
}

/** ENT2: said in the prompt in place of a picture that could show a hidden value (the model is told the truth: it can read the page text instead). */
export const PICTURE_WITHHELD = 'A picture of the page was withheld because the page shows values that are hidden from you (such as a card or account number). Use the page text instead.'
const isPicture = (o: Record<string, unknown>): boolean => {
  const t = String(o.type ?? '')
  const mt = String(o.mediaType ?? o.media_type ?? o.mimeType ?? '')
  return /^image/i.test(t) || t === 'media' || ((t === 'file' || t === 'file-data' || t === 'file-url') && /^image\//i.test(mt))
}
/** Every picture inside a value (a message part, a tool result's content list) replaced by the plain note. */
function withholdPictures(value: Json, counter: { n: number }): Json {
  if (Array.isArray(value)) return value.map((v) => withholdPictures(v as Json, counter))
  if (value && typeof value === 'object') {
    const o = value as Record<string, Json>
    if (isPicture(o as Record<string, unknown>)) { counter.n += 1; return { type: 'text', text: PICTURE_WITHHELD } }
    let changed = false
    const out: Record<string, Json> = {}
    for (const [k, v] of Object.entries(o)) { const nv = withholdPictures(v, counter); if (nv !== v) changed = true; out[k] = nv }
    return changed ? out : value
  }
  return value
}

/**
 * The prompt with every text masked. A picture is not text, so it cannot be masked: when ANY value was hidden in this prompt (the page shows a card, an account, a key), every picture in the
 * prompt is replaced by one plain sentence (ENT2); a prompt with nothing to hide keeps its pictures.
 */
export function maskPrompt(prompt: LanguageModelV4CallOptions['prompt'], m: Masker): LanguageModelV4CallOptions['prompt'] {
  const cache = new Map<string, string>()
  let hidden = false
  const text = (s: string, user: boolean): string => {
    if (s.length < 8) return s
    const key = `${user ? 'u' : 'a'}${s}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    const r = m.maskWithEnvelopes(s, user).text
    if (r !== s) hidden = true
    if (cache.size < 400) cache.set(key, r)
    return r
  }
  const masked = (prompt as unknown as Array<{ role: string; content: unknown }>).map((msg) => {
    const user = msg.role === 'user'
    if (typeof msg.content === 'string') return { ...msg, content: text(msg.content, user) }
    if (!Array.isArray(msg.content)) return msg
    let changed = false
    const parts = (msg.content as Array<Record<string, Json>>).map((part) => {
      const t = part.type
      let next = part
      if ((t === 'text' || t === 'reasoning') && typeof part.text === 'string') { const s = text(part.text, user); if (s !== part.text) next = { ...part, text: s } }
      else if (t === 'tool-call' && part.input !== undefined) { const i = deep(part.input, (s) => text(s, false)); if (i !== part.input) next = { ...part, input: i } }
      else if (t === 'tool-result' && part.output !== undefined) { const o = deep(part.output, (s) => text(s, false)); if (o !== part.output) next = { ...part, output: o } }
      if (next !== part) changed = true
      return next
    })
    return changed ? { ...msg, content: parts } : msg
  })
  if (!hidden) return masked as unknown as LanguageModelV4CallOptions['prompt']
  const counter = { n: 0 }
  const out = withholdPictures(masked as unknown as Json, counter)
  return (counter.n > 0 ? out : masked) as unknown as LanguageModelV4CallOptions['prompt']
}

/** A stream of the model's output with placeholders put back. A placeholder split across two text chunks is held back until it is whole (at most 32 characters). */
function revealStream(src: ReadableStream<LanguageModelV4StreamPart>, m: Masker): ReadableStream<LanguageModelV4StreamPart> {
  const pending = new Map<string, string>()
  const flushOf = (id: string): string => { const p = pending.get(id) ?? ''; pending.delete(id); return p }
  return src.pipeThrough(new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
    transform(part, controller) {
      const p = part as unknown as { type: string; id?: string; delta?: string; input?: string }
      if (p.type === 'text-delta' && typeof p.delta === 'string') {
        const id = p.id ?? ''
        let t = (pending.get(id) ?? '') + p.delta
        pending.delete(id)
        const open = t.lastIndexOf('[')
        if (open >= 0 && t.indexOf(']', open) < 0 && t.length - open <= 32) { pending.set(id, t.slice(open)); t = t.slice(0, open) }
        if (t) controller.enqueue({ ...part, delta: m.unmask(t).text } as unknown as LanguageModelV4StreamPart)
        return
      }
      if (p.type === 'text-end') { const rest = flushOf(p.id ?? ''); if (rest) controller.enqueue({ type: 'text-delta', id: p.id, delta: m.unmask(rest).text } as unknown as LanguageModelV4StreamPart) }
      controller.enqueue(part)
    },
    flush(controller) {
      for (const [id, rest] of pending) controller.enqueue({ type: 'text-delta', id, delta: m.unmask(rest).text } as unknown as LanguageModelV4StreamPart)
      pending.clear()
    },
  }))
}

function revealContent(content: unknown, m: Masker): unknown {
  if (!Array.isArray(content)) return content
  return content.map((part: Record<string, Json>) => {
    if (part.type === 'text' && typeof part.text === 'string') return { ...part, text: m.unmask(part.text).text }
    return part
  })
}

export function maskModel<M extends LanguageModelV4>(model: M, o: MaskModelOptions): M {
  if (!o.cloud) return model
  const masker = o.masker ?? activeMasker
  const live = (): Masker | undefined => { const m = masker(); return m?.active() ? m : undefined }
  return new Proxy(model, {
    get(target, prop) {
      if (prop === 'doGenerate') {
        return async (options: LanguageModelV4CallOptions) => {
          const m = live()
          if (!m) return target.doGenerate(options)
          const res = await target.doGenerate({ ...options, prompt: maskPrompt(options.prompt, m) })
          return { ...res, content: revealContent((res as { content?: unknown }).content, m) } as Awaited<ReturnType<M['doGenerate']>>
        }
      }
      if (prop === 'doStream') {
        return async (options: LanguageModelV4CallOptions) => {
          const m = live()
          if (!m) return target.doStream(options)
          const res = await target.doStream({ ...options, prompt: maskPrompt(options.prompt, m) })
          return { ...res, stream: revealStream(res.stream, m) }
        }
      }
      const v = Reflect.get(target, prop, target)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}
