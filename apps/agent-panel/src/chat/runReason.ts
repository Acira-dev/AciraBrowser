// SPDX-License-Identifier: AGPL-3.0-only
// Why a run ended in error, in the core's own words. A leaf module (no components, no store writes) so the chat transport can read it without a cycle through the error card.
// FIX17: the reason of a task that could not start ("Sign in to ChatGPT (Codex) again in Settings > Model.") reaches the panel on the failure NOTICE; the run.state line often carries none,
// so the stream's error used to say only "The task ended with an error".
import type { RunView } from '../state/runs'

/** What the run's own notices say about why it ended (the category survives the automatic retries; the engine's last sentence is generic). */
export function runErrorText(run: RunView): string {
  const bits: string[] = []
  if (run.stateReason) bits.push(run.stateReason)
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind !== 'event' || t.event.type !== 'notice') continue
    const v = t.event.values ?? {}
    if (t.event.tpl === 'notice.run_failed' || t.event.tpl === 'notice.provider_unavailable') { if (v.reason) bits.push(String(v.reason)) }
    else if (t.event.tpl === 'notice.provider_retry') { bits.push(`${String(v.code ?? '')} ${String(v.reason ?? '')}`) }
  }
  return sentenceOnce(bits)
}

/**
 * R101 NEG: the run's own failure sentence is on the run's state AND on its notice ("Failed to process successful response" twice on the card). Each sentence is said once: a piece the
 * text already holds is dropped (case and spacing aside), and a piece that is one sentence written twice in a row reads once.
 */
export function sentenceOnce(bits: readonly string[]): string {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()
  const key = (s: string): string => norm(s).toLowerCase().replace(/[.!\s]+$/, '')
  const kept: string[] = []
  for (const raw of bits) {
    const t = norm(raw)
    if (!t) continue
    const k = key(t)
    if (kept.some(x => key(x).includes(k))) continue
    // a piece that already holds what was kept (a longer version of it) replaces it
    for (let i = kept.length - 1; i >= 0; i--) if (k.includes(key(kept[i]!))) kept.splice(i, 1)
    kept.push(t)
  }
  return norm(kept.join(' ')).replace(/^(.{8,}?)(?:\s+\1)+$/i, '$1')
}

/** The core's own words for a model connection that has to be signed in again: "Sign in to X again in Settings > Model." (a model that cannot be built), "Your X sign-in has expired or was revoked. Sign in again in Settings > Model." (the service refused the token). */
export const SIGN_IN_SENTENCE = /sign-in has expired|sign in again in settings|sign in to [^.]{1,60}\bagain\b/i

/** The run ended because its model connection needs signing in again (its reason says so): the card names it and offers the way to Settings > Model. */
export const needsSignIn = (run: RunView): boolean => run.state === 'error' && SIGN_IN_SENTENCE.test(runErrorText(run))
