// SPDX-License-Identifier: AGPL-3.0-only
// What context window a LOCAL model is really served with (see providers/ollama-context.ts for Ollama). LM Studio reports the context
// the loaded model runs with on its own REST API; a window below what the agent needs silently cuts the start of the prompt, so the
// person is told in plain words (never changed automatically: that is the person's setting in LM Studio).

export const LMSTUDIO_MIN_AGENT_CONTEXT = 8_192

export interface LmStudioContext {
  /** Context length of the LOADED instance (undefined when the model is not loaded). */
  loaded?: number
  max?: number
  warning?: string
}

const root = (host: string | undefined): string => (host ?? 'http://127.0.0.1:1234').replace(/\/+$/, '').replace(/\/v1$/, '')

/** Never throws; unknown stays undefined. */
export async function getLmStudioContext(opts: { host?: string; model: string; fetch?: typeof fetch; signal?: AbortSignal }): Promise<LmStudioContext> {
  try {
    const timeout = AbortSignal.timeout(5_000)
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
    const res = await (opts.fetch ?? globalThis.fetch)(`${root(opts.host)}/api/v0/models`, { signal, headers: { accept: 'application/json' } })
    if (!res.ok) return {}
    const body = (await res.json()) as { data?: Array<{ id?: string; state?: string; loaded_context_length?: number; max_context_length?: number }> }
    const m = (body.data ?? []).find((x) => x.id === opts.model)
    if (!m) return {}
    const loaded = typeof m.loaded_context_length === 'number' ? m.loaded_context_length : undefined
    const max = typeof m.max_context_length === 'number' ? m.max_context_length : undefined
    const warning =
      loaded !== undefined && loaded < LMSTUDIO_MIN_AGENT_CONTEXT
        ? `LM Studio is serving this model with ${loaded.toLocaleString('en-US')} tokens. Acira needs at least ${LMSTUDIO_MIN_AGENT_CONTEXT.toLocaleString('en-US')}: raise the context length when you load the model in LM Studio.`
        : undefined
    return { ...(loaded !== undefined ? { loaded } : {}), ...(max !== undefined ? { max } : {}), ...(warning ? { warning } : {}) }
  } catch {
    return {}
  }
}
