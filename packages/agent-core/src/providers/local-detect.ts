// SPDX-License-Identifier: AGPL-3.0-only
// Probes the usual local model servers so the provider picker can offer "Local: N models found".

import type { ProviderKind } from '../contracts'

export interface LocalModel {
  id: string
  /** Human size/quant string when the server reports one (Ollama), e.g. "14.8B Q4_K_M". */
  detail?: string
  /** Bytes on disk (Ollama). */
  sizeBytes?: number
}

export interface LocalProviderDetection {
  kind: Extract<ProviderKind, 'ollama' | 'lmstudio'>
  /** Server root, e.g. http://127.0.0.1:11434 */
  host: string
  /** OpenAI-compatible base URL to store in the ProviderConfig. */
  baseUrl: string
  reachable: boolean
  models: LocalModel[]
  /** Why it is not reachable (connection refused, timeout, ...). Never contains secrets. */
  error?: string
}

export interface DetectLocalOptions {
  ollamaHost?: string
  lmstudioHost?: string
  /** Per-probe timeout (default 1500 ms). */
  timeoutMs?: number
  /** Caller cancellation. */
  signal?: AbortSignal
  fetch?: typeof fetch
}

export const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434'
export const DEFAULT_LMSTUDIO_HOST = 'http://127.0.0.1:1234'
export const LOCAL_PROBE_TIMEOUT_MS = 1_500

async function getJson(url: string, opts: DetectLocalOptions): Promise<unknown> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const res = await (opts.fetch ?? globalThis.fetch)(url, { signal, headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

function describeError(error: unknown, timeoutMs: number): string {
  const message = error instanceof Error ? error.message : String(error)
  const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code
  if (/timeout|aborted/i.test(message)) return `no response within ${timeoutMs} ms`
  if (cause === 'ECONNREFUSED' || /ECONNREFUSED|fetch failed/i.test(message)) return 'not running (connection refused)'
  // something else answers on that port (a web page, plain text): the JSON reader's own words are no use to the person
  if (/JSON|Unexpected token|Unexpected end|not valid/i.test(message)) return 'something else answers there, not a model server'
  // a program error of ours (an answer in a shape we did not expect) is never shown as it is
  if (/Cannot read propert|is not iterable|is not a function|is not defined|undefined/i.test(message)) return 'it answered in a way Acira could not read'
  return message.slice(0, 200)
}

/** The entries of a list a server sent (objects only; anything else is no list). */
const rowsOf = (v: unknown): Array<Record<string, any>> => (Array.isArray(v) ? v.filter((x): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)) : [])
/** A model id a server sent: text, no control characters, a sane length. */
const idOf = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const id = v.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return id && id.length <= 300 ? id : undefined
}

function isEmbeddingOnly(name: string): boolean {
  return /embed|bge-|nomic-bert|rerank/i.test(name)
}

async function probeOllama(opts: DetectLocalOptions): Promise<LocalProviderDetection> {
  const host = (opts.ollamaHost ?? DEFAULT_OLLAMA_HOST).replace(/\/+$/, '')
  const base: LocalProviderDetection = { kind: 'ollama', host, baseUrl: `${host}/v1`, reachable: false, models: [] }
  try {
    const json = (await getJson(`${host}/api/tags`, opts)) as { models?: unknown } | null
    const models: LocalModel[] = []
    for (const m of rowsOf(json?.models)) {
      const id = idOf(m.model) ?? idOf(m.name)
      const family = typeof m.details?.family === 'string' ? m.details.family : ''
      if (!id || isEmbeddingOnly(id) || isEmbeddingOnly(family)) continue
      const detail = [m.details?.parameter_size, m.details?.quantization_level].filter((x): x is string => typeof x === 'string' && x.length > 0).join(' ').slice(0, 60)
      models.push({ id, ...(detail ? { detail } : {}), ...(typeof m.size === 'number' ? { sizeBytes: m.size } : {}) })
    }
    return { ...base, reachable: true, models }
  } catch (error) {
    return { ...base, error: describeError(error, opts.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS) }
  }
}

async function probeLmStudio(opts: DetectLocalOptions): Promise<LocalProviderDetection> {
  const host = (opts.lmstudioHost ?? DEFAULT_LMSTUDIO_HOST).replace(/\/+$/, '')
  const base: LocalProviderDetection = { kind: 'lmstudio', host, baseUrl: `${host}/v1`, reachable: false, models: [] }
  try {
    const json = (await getJson(`${host}/v1/models`, opts)) as { data?: unknown } | null
    const models: LocalModel[] = []
    for (const m of rowsOf(json?.data)) {
      const id = idOf(m.id)
      if (!id || isEmbeddingOnly(id)) continue
      models.push({ id })
    }
    return { ...base, reachable: true, models }
  } catch (error) {
    return { ...base, error: describeError(error, opts.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS) }
  }
}

/**
 * Probes Ollama (/api/tags) and LM Studio (/v1/models) in parallel with a 1.5 s timeout each.
 * Always returns both entries (filter on `reachable`); never throws.
 */
export async function detectLocalProviders(options: DetectLocalOptions = {}): Promise<LocalProviderDetection[]> {
  return Promise.all([probeOllama(options), probeLmStudio(options)])
}
