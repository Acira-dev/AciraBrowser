// SPDX-License-Identifier: AGPL-3.0-only
// Local models and their memory (context window). Ollama serves a small window by default (4k tokens on many machines) and its
// /v1 endpoint cannot change that per request, so the start of Acira's prompt gets cut. "Prepare model" (providers.prepare, only when
// the person presses it) makes a copy with a 16k window: nothing is downloaded, the original stays. LM Studio models are loaded with
// whatever Context Length the person chose in LM Studio: below 8k the panel shows main's warning and how to raise it. Never automatic.
// IPC (R, providers-service.ts):
//   providers.test    { providerId | kind, model, baseUrl } -> { ok, models?, context?: { served?, max?, tooSmall?, warning? } }
//   providers.prepare { providerId, numCtx? } (panel only, up to about a minute, no progress events)
//                     -> { ok:true, model, numCtx, created, previousModel? } | { ok:false, error }
//   providers.list rows carry contextWindow (the window the agent is told about)
import { ipc } from '../../ipc/client'
import type { LocalContext, ProviderPrepareResult } from '../../ipc/types'
import { stripInvisible } from '../../ui/safeText'

import { tr } from '../../ui/tr'
export const OLLAMA_ENV_HINT = 'OLLAMA_CONTEXT_LENGTH=16384'

const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined)
const plain = (s: unknown, max = 160): string => stripInvisible(typeof s === 'string' ? s : '').replace(/\s+/g, ' ').trim().slice(0, max)

/** "16k tokens" for the usual powers of two (4096 -> "4k tokens"), the plain number otherwise. */
export function formatTokens(n: number): string {
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}k tokens` : `${n.toLocaleString('en-US')} tokens`
}

/** A window in tokens as words a person knows: a token is about three quarters of a word ("about 12,500 words"). */
export const chatWords = (n: number): string => `about ${(Math.max(500, Math.round((n * 0.75) / 500) * 500)).toLocaleString('en-US')} words`

/** What providers.test reports for a local model. `tooSmall` is main's verdict (Ollama under 12k, LM Studio under 8k); `warning` is its plain-words text. */
export function normalizeContext(raw: unknown): LocalContext | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const served = count(r.served)
  const max = count(r.max)
  const warning = plain(r.warning, 300)
  if (served === undefined && max === undefined && typeof r.tooSmall !== 'boolean') return undefined
  return {
    ...(served !== undefined ? { served } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(typeof r.tooSmall === 'boolean' ? { tooSmall: r.tooSmall } : {}),
    ...(warning ? { warning } : {}),
  }
}

export type Advice = 'ok' | 'prepare' | 'raise' | 'unknown'

/** What to offer. "Prepare model" only for an Ollama model that main says is too small; LM Studio only gets a warning. */
export function adviceFor(kind: string, ctx: LocalContext | undefined): Advice {
  if (!ctx) return 'unknown'
  if (ctx.tooSmall === true) return kind === 'ollama' ? 'prepare' : kind === 'lmstudio' ? 'raise' : 'ok'
  return 'ok'
}

export const preparingText = (model: string): string => tr("pn.model.localContext.preparingForAciraMoreRoom", { value: plain(model, 80) })
export const memoryLine = (served: number): string => tr("pn.model.localContext.remembersOfChat", { served: chatWords(served) })
export const PREPARE_DISCLOSURE = tr("pn.model.localContext.preparingAddsACopyOf")

/** Main's warning when it sent one; the same facts in the panel's own words otherwise. */
export function prepareWarning(model: string, ctx: LocalContext): string {
  return ctx.warning ?? tr("pn.model.localContext.isRunningInOllamaWith", { value: plain(model, 80), chat: ctx.served !== undefined ? `${chatWords(ctx.served)} of chat` : 'too little chat', _288: chatWords(12_288) })
}
export function raiseWarning(model: string, ctx: LocalContext): string {
  const limit = ctx.max !== undefined && ctx.max < 16_384 ? tr("pn.model.localContext.thisModelCanHoldUp", { max: chatWords(ctx.max) }) : ''
  return `${ctx.warning ?? tr("pn.model.localContext.isLoadedInLmStudio", { value: plain(model, 80), chat: ctx.served !== undefined ? `${chatWords(ctx.served)} of chat` : 'too little chat', _192: chatWords(8_192) })}${limit}`
}
export const RAISE_HOW = tr("pn.model.localContext.inLmStudioOpenThe")

export type PrepareOutcome = { kind: 'done'; model: string; numCtx: number; created: boolean; previousModel?: string } | { kind: 'failed'; message: string }

/** Ask main to prepare the provider's Ollama model. Main switches the provider to the copy itself; the caller only reloads the list.
 *  Never throws: a refusal or an older shell without the channel is a plain failure. */
export async function prepareModel(providerId: string): Promise<PrepareOutcome> {
  try {
    const res = await ipc().invoke<ProviderPrepareResult | undefined>('providers.prepare', { providerId })
    if (res && res.ok === true && typeof res.model === 'string' && res.model.trim()) {
      const previous = plain(res.previousModel, 120)
      return { kind: 'done', model: plain(res.model, 120), numCtx: count(res.numCtx) ?? 16_384, created: res.created !== false, ...(previous ? { previousModel: previous } : {}) }
    }
    const reason = plain((res as { error?: unknown } | undefined)?.error ?? (res as { message?: unknown } | undefined)?.message)
    return { kind: 'failed', message: reason || tr("pn.model.localContext.ollamaDidNotSayWhy") }
  } catch (e) {
    return { kind: 'failed', message: plain(e instanceof Error ? e.message : '') || tr("pn.model.localContext.ollamaCouldNotBeReached") }
  }
}

export const failedText = (model: string, reason: string): string => tr("pn.model.localContext.couldnTPrepareYouCan", { value: plain(model, 80), reason: reason, OLLAMA_ENV_HINT: OLLAMA_ENV_HINT })

/** "llama3.1:8b -> acira-llama3.1-8b-16k, memory 16k tokens" */
export function doneText(o: Extract<PrepareOutcome, { kind: 'done' }>): string {
  const change = o.previousModel ? `${o.previousModel} → ${o.model}` : o.model
  return tr("pn.model.localContext.doneItNowRemembersOf", { change: change, numCtx: chatWords(o.numCtx), unchanged: o.created && o.previousModel ? ' Your original model is unchanged.' : '' })
}
