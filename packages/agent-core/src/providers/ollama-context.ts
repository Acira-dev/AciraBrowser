// SPDX-License-Identifier: AGPL-3.0-only
// Ollama serves a model with a SMALL default context window (4096 tokens on a 12 GB GPU in Ollama 0.40) no matter what the model
// supports, and its OpenAI-compatible endpoint (/v1) cannot change that per request (`options.num_ctx` is ignored there). A browsing
// agent's first request alone (compact prompt + tool schemas + a page outline) is 5-6k tokens, so with the default Ollama silently
// truncates the START of the prompt and the model never sees its instructions. Acira therefore:
//   1. reads the context the model is actually served with (`/api/ps`) and the model's maximum (`/api/show`),
//   2. when it is too small, offers a derived model with `num_ctx` set (`/api/create`: metadata only, the weights are shared and
//      nothing is downloaded), e.g. `acira-qwen3-8b-16k`, and tells the profile the real window (so compaction fires on time).
// Nothing here runs without a caller (the settings screen / eval runner); it never changes an existing model.

export const OLLAMA_MIN_AGENT_CONTEXT = 12_288
export const OLLAMA_DEFAULT_TARGET_CONTEXT = 16_384
export const OLLAMA_CONTEXT_TIMEOUT_MS = 5_000

export interface OllamaContextOptions {
  /** Server root, e.g. http://127.0.0.1:11434 (a trailing /v1 is accepted and removed). */
  host: string
  model: string
  fetch?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}

export interface OllamaContextInfo {
  /** Context length of the RUNNING instance (undefined when the model is not loaded right now). */
  served?: number
  /** The most the model supports (from its metadata), when the server reports it. */
  max?: number
  /** True when `served` is known and below what the agent needs. */
  tooSmall: boolean
}

export function ollamaRoot(host: string): string {
  return host.replace(/\/+$/, '').replace(/\/v1$/, '')
}

async function call<T>(opts: OllamaContextOptions, path: string, init?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T> {
  const timeout = AbortSignal.timeout(init?.timeoutMs ?? opts.timeoutMs ?? OLLAMA_CONTEXT_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const res = await (opts.fetch ?? globalThis.fetch)(`${ollamaRoot(opts.host)}${path}`, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    signal,
    headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  })
  if (!res.ok) throw new Error(`Ollama ${path}: HTTP ${res.status}`)
  return (await res.json()) as T
}

const sameModel = (a: string | undefined, b: string): boolean => !!a && (a === b || a === `${b}:latest` || `${a}:latest` === b)

/** What context is this model served with, and what could it be? Never throws (unknown fields stay undefined). */
export async function getOllamaContext(opts: OllamaContextOptions, minimum = OLLAMA_MIN_AGENT_CONTEXT): Promise<OllamaContextInfo> {
  let served: number | undefined
  let max: number | undefined
  try {
    const ps = await call<{ models?: Array<{ name?: string; model?: string; context_length?: number }> }>(opts, '/api/ps')
    const running = (ps.models ?? []).find((m) => sameModel(m.model ?? m.name, opts.model))
    if (typeof running?.context_length === 'number') served = running.context_length
  } catch {
    // not reachable / older server: unknown
  }
  try {
    const show = await call<{ model_info?: Record<string, unknown>; parameters?: string }>(opts, '/api/show', { body: { model: opts.model } })
    for (const [k, v] of Object.entries(show.model_info ?? {})) if (k.endsWith('.context_length') && typeof v === 'number') max = v
    // A model that already carries `PARAMETER num_ctx N` (ours, or the person's) is served with N when loaded.
    const m = /^\s*num_ctx\s+(\d+)/m.exec(show.parameters ?? '')
    if (served === undefined && m) served = Number(m[1])
  } catch {
    // unknown
  }
  return { ...(served !== undefined ? { served } : {}), ...(max !== undefined ? { max } : {}), tooSmall: served !== undefined && served < minimum }
}

export function derivedModelName(model: string, numCtx: number): string {
  const base = model.replace(/:latest$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()
  return `acira-${base}-${Math.round(numCtx / 1024)}k`
}

/** Target window for a model: the wanted size, never above what the model supports. */
export function pickNumCtx(max: number | undefined, wanted = OLLAMA_DEFAULT_TARGET_CONTEXT): number {
  return max && max > 0 ? Math.min(wanted, max) : wanted
}

export interface EnsureContextResult {
  /** The model id to use (the original when it is already served with enough context). */
  model: string
  numCtx: number
  created: boolean
}

/**
 * Makes sure there is a model variant served with `numCtx` tokens. Creates `acira-<model>-<n>k` from the original with
 * `PARAMETER num_ctx` (idempotent; the original is untouched; weights are shared, nothing is downloaded). Throws on failure.
 * The CALLER decides when to run this (it adds a model entry to the person's Ollama): ask first in the product.
 */
export async function ensureOllamaContext(opts: OllamaContextOptions, wanted = OLLAMA_DEFAULT_TARGET_CONTEXT): Promise<EnsureContextResult> {
  const info = await getOllamaContext(opts)
  const numCtx = pickNumCtx(info.max, wanted)
  if (info.served !== undefined && info.served >= numCtx) return { model: opts.model, numCtx: info.served, created: false }
  const name = derivedModelName(opts.model, numCtx)
  const tags = await call<{ models?: Array<{ name?: string; model?: string }> }>(opts, '/api/tags')
  if ((tags.models ?? []).some((m) => sameModel(m.model ?? m.name, name))) return { model: name, numCtx, created: false }
  // R101 land7b: a copy is only ever made of a model THIS server already has. `/api/create ... from: <model>` on a model that is not on the machine makes Ollama DOWNLOAD it first (found when a test
  // configured `qwen3:14b` and Ollama began pulling 9 GB). A server that does not answer fails above, with its own error.
  if (!(tags.models ?? []).some((m) => sameModel(m.model ?? m.name, opts.model))) throw new Error(`Ollama does not have ${opts.model} on this computer: nothing to prepare (no copy is made, nothing is downloaded)`.slice(0, 300))
  const out = await call<{ status?: string; error?: string }>(opts, '/api/create', {
    body: { model: name, from: opts.model, parameters: { num_ctx: numCtx }, stream: false },
    timeoutMs: 60_000,
  })
  if (out.error || (out.status && out.status !== 'success')) throw new Error(`Ollama could not create ${name}: ${out.error ?? out.status}`.slice(0, 300))
  return { model: name, numCtx, created: true }
}
