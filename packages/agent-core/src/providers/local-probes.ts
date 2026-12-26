// SPDX-License-Identifier: AGPL-3.0-only
// Auto-probe of the other local OpenAI-compatible servers on their default ports (llama.cpp 8080, vLLM 8000, Jan 1337, KoboldCpp 5001),
// next to Ollama / LM Studio (local-detect.ts). Loopback only, 1.5 s per probe, nothing is sent but GET requests, never throws.
// A server counts as found only when /v1/models answers with an OpenAI-shaped list (or, for Jan, which asks for a key by default, 401/403).

import { LOCAL_PROBE_TIMEOUT_MS, type LocalModel } from './local-detect'
import { PROVIDER_PRESETS, type ProviderPreset } from './presets'

export interface LocalPresetDetection {
  preset: string
  /** The row kind the preset carries (local OpenAI-compatible server). */
  kind: 'lmstudio'
  host: string
  baseUrl: string
  reachable: boolean
  /** The server answered but wants an API key (Jan). */
  needsKey?: boolean
  models: LocalModel[]
  /** The window the server runs with, when it reports one (llama.cpp /props, vLLM max_model_len). */
  contextWindow?: number
  error?: string
}

export interface DetectLocalPresetsOptions {
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: typeof fetch
  /** Probe only these preset ids (default: every local preset with a probe port). */
  only?: readonly string[]
  /** Replace 127.0.0.1 (tests: a mock server host). */
  host?: string
}

const EMBEDDING = /embed|bge-|nomic-bert|rerank/i

async function get(url: string, o: DetectLocalPresetsOptions): Promise<{ status: number; json?: unknown }> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS)
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout
  // S3 / SEC-I6d: a program on a default port must not be able to bounce the probe to another (internal) address: a redirect is "not this server"
  const res = await (o.fetch ?? globalThis.fetch)(url, { signal, headers: { accept: 'application/json' }, redirect: 'manual' })
  if (res.status >= 300 && res.status < 400) return { status: res.status }
  if (res.status === 401 || res.status === 403) return { status: res.status }
  if (!res.ok) return { status: res.status }
  try {
    return { status: res.status, json: await res.json() }
  } catch {
    return { status: res.status }
  }
}

function describe(error: unknown, timeoutMs: number): string {
  const message = error instanceof Error ? error.message : String(error)
  const cause = (error as { cause?: { code?: string } } | undefined)?.cause?.code
  if (/timeout|aborted/i.test(message)) return `no response within ${timeoutMs} ms`
  if (cause === 'ECONNREFUSED' || /ECONNREFUSED|fetch failed/i.test(message)) return 'not running (connection refused)'
  return message.slice(0, 200)
}

async function probe(p: ProviderPreset, o: DetectLocalPresetsOptions): Promise<LocalPresetDetection> {
  const host = `http://${o.host ?? '127.0.0.1'}:${p.probePort}`
  const base: LocalPresetDetection = { preset: p.id, kind: 'lmstudio', host, baseUrl: `${host}/v1`, reachable: false, models: [] }
  try {
    const r = await get(`${host}/v1/models`, o)
    if ((r.status === 401 || r.status === 403) && p.id === 'jan') return { ...base, reachable: true, needsKey: true }
    const data = (r.json as { data?: Array<{ id?: unknown; max_model_len?: unknown; owned_by?: unknown }> } | undefined)?.data
    if (!Array.isArray(data)) return { ...base, error: r.status === 200 ? 'answered, but not like an OpenAI-compatible server' : `HTTP ${r.status}` }
    // Keep the port honest: 8000 is also a common dev-server port, so vLLM must say it is vLLM
    if (p.id === 'vllm' && data.length > 0 && !data.some((m) => m?.owned_by === 'vllm')) return { ...base, error: 'answered, but not like vLLM' }
    const models: LocalModel[] = []
    let contextWindow: number | undefined
    for (const m of data) {
      if (typeof m?.id !== 'string' || EMBEDDING.test(m.id)) continue
      models.push({ id: m.id })
      if (typeof m.max_model_len === 'number' && m.max_model_len > 0) contextWindow = contextWindow ?? m.max_model_len
    }
    if (p.id === 'llamacpp') {
      // llama-server reports the running window on /props; without it the 8080 answer could be any server
      const props = await get(`${host}/props`, o).catch(() => ({ status: 0 }) as { status: number; json?: unknown })
      const settings = (props.json as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown } | undefined)
      const n = settings?.default_generation_settings?.n_ctx ?? settings?.n_ctx
      if (props.status !== 200) return { ...base, error: 'answered, but not like llama.cpp (no /props)' }
      if (typeof n === 'number' && n > 0) contextWindow = n
    }
    return { ...base, reachable: true, models, ...(contextWindow ? { contextWindow } : {}) }
  } catch (error) {
    return { ...base, error: describe(error, o.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS) }
  }
}

/** Probes every local preset with a default port, in parallel. Always returns one entry per probed preset (filter on `reachable`). */
export async function detectLocalPresets(options: DetectLocalPresetsOptions = {}): Promise<LocalPresetDetection[]> {
  const targets = PROVIDER_PRESETS.filter((p) => p.local && p.probePort && (!options.only || options.only.includes(p.id)))
  return Promise.all(targets.map((p) => probe(p, options)))
}

/** The window a local preset server reports for its running model (used by "Test"); undefined when it does not say. */
export async function localPresetContext(presetId: string, baseUrl: string, model: string, o: Pick<DetectLocalPresetsOptions, 'fetch' | 'signal'> = {}): Promise<number | undefined> {
  try {
    const root = baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
    if (presetId === 'llamacpp') {
      const props = await get(`${root}/props`, { ...o, timeoutMs: 3_000 })
      const s = props.json as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown } | undefined
      const n = s?.default_generation_settings?.n_ctx ?? s?.n_ctx
      return typeof n === 'number' && n > 0 ? n : undefined
    }
    if (presetId === 'vllm') {
      const r = await get(`${root}/v1/models`, { ...o, timeoutMs: 3_000 })
      const data = (r.json as { data?: Array<{ id?: unknown; max_model_len?: unknown }> } | undefined)?.data
      const m = data?.find((x) => x.id === model) ?? data?.[0]
      return typeof m?.max_model_len === 'number' && m.max_model_len > 0 ? m.max_model_len : undefined
    }
  } catch {
    /* the window is optional information */
  }
  return undefined
}
