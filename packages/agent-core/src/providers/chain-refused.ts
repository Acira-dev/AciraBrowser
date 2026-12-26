// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (gap 4.1, "content stays on this computer"): the fallback chain (providers/fallback.ts) needed another model, and every candidate left is
// one the task may not be handed to: the task holds pages of a site that must stay on this computer (runtime/content-gate.ts) and the candidates are not on it.
// The call fails with THIS error instead of falling back; the runtime stops the task with one plain sentence (runtime/run-manager.ts, notice.content_stop).

export const CHAIN_REFUSED_MESSAGE = 'The model stopped working, and this task holds pages that stay on this computer. Acira stopped instead of handing them to a model that is not on it.'

export class ChainRefusedError extends Error {
  /** The failure of the model that was in use (a rate limit, an outage): what made a switch necessary. */
  readonly original: unknown

  constructor(original?: unknown) {
    super(CHAIN_REFUSED_MESSAGE)
    this.name = 'ChainRefusedError'
    this.original = original
  }
}

/** True for the error above, also when the AI SDK wrapped it (RetryError.lastError / errors, cause). Never throws. */
export function isChainRefused(error: unknown, depth = 0): boolean {
  try {
    if (!error || typeof error !== 'object' || depth > 4) return false
    if (error instanceof ChainRefusedError || (error as { name?: unknown }).name === 'ChainRefusedError') return true
    const e = error as { lastError?: unknown; errors?: unknown; cause?: unknown }
    if (isChainRefused(e.lastError, depth + 1) || isChainRefused(e.cause, depth + 1)) return true
    return Array.isArray(e.errors) && e.errors.some((x) => isChainRefused(x, depth + 1))
  } catch {
    return false
  }
}
