// SPDX-License-Identifier: AGPL-3.0-only
// USAGE (23 Nov): how much of a person's plan / quota / credit is used, and when it resets, as the PROVIDER reports it (response headers, stream events,
// the provider's own cheap official endpoint, a hosted agent's rate-limit event). Plain data: no model is involved, nothing here is ever invented, and
// no secret is stored. Words are not built here: the label is a small structure the panel turns into a sentence of the person's language.

export type UsageUnit = 'percent' | 'requests' | 'tokens' | 'credits' | 'usd'

export type UsageLabelKind =
  /** "5-hour limit" (n = hours). */
  | 'hours'
  /** O10: "30-minute limit" (n = minutes), a window under an hour. */
  | 'minutes'
  /** "3-day limit" (n = days). */
  | 'days'
  | 'weekly'
  | 'daily'
  | 'monthly'
  /** "Requests per minute" / "Tokens per minute". */
  | 'requests'
  | 'tokens'
  | 'credits'
  /** A spend cap on a key. */
  | 'budget'
  /** Only the provider's own name for it (`name`). */
  | 'named'
  | 'window'

export interface UsageLabel {
  kind: UsageLabelKind
  n?: number
  /** The provider's own name for the limit or the model it is for ("Sonnet", "gpt-5.3-codex-spark"). Short, never a secret. */
  name?: string
}

export type UsageSource = 'headers' | 'stream' | 'endpoint' | 'agent'

export interface UsageWindow {
  /** Stable inside one connection ("primary", "secondary", "five_hour", "requests", ...). */
  id: string
  label: UsageLabel
  /** `quota` = the plan / credit the person pays for; `rate` = a per-minute rate limit (shown quietly; the ring counts it only when it is nearly reached). */
  scope: 'quota' | 'rate'
  unit: UsageUnit
  /**
   * 0..1 of the window USED, when the provider says (or used and limit do). ALWAYS "used", never "left": a provider that reports what is left is converted by its parser (1 - left), so a bar
   * fills as use grows for every connection and a number means the same thing everywhere.
   */
  usedFraction?: number
  /**
   * LEVELS: how the provider's OWN app words this window, so the person reads the same number in both places: 'left' = "94% left" (the ChatGPT / Codex apps count DOWN), 'used' (default) = "6% used"
   * (Claude's count UP). Only the words follow it; the bar and every calculation use `usedFraction`.
   */
  show?: 'used' | 'left'
  used?: number
  limit?: number
  /** A balance with no known limit ("12.5 credits"). */
  remaining?: number
  /** Epoch ms when the window resets, when the provider says. */
  resetsAt?: number
  source: UsageSource
  updatedAt: number
}

export type UsageState = 'ok' | 'stale' | 'unavailable'

export interface UsageView {
  windows: UsageWindow[]
  state: UsageState
  /** Epoch ms of the newest reading. */
  updatedAt?: number
  /** The provider's plan words when it says ("plus", "pro"). */
  plan?: string
  /** The provider said the limit is reached (a window at 100 %, or its own flag). */
  limitReached?: boolean
  /** The connection has a cheap official endpoint: the refresh control is shown. */
  canRefresh: boolean
}

/** What the usage IPC answers: one entry per connection that has anything to show, plus the ones that never report (so Settings can say so honestly). */
export interface UsageReport {
  /** Connection key: a provider id ("sub-chatgpt-codex", "p-12ab") or "a:<agent id>" for a hosted coding agent. */
  key: string
  view?: UsageView
  /** True when this kind of connection can never report usage (a local model, an API key whose provider exposes nothing). */
  noReport?: boolean
  /** The connection is a model on this computer: it has no plan limit (the panel's limits ring then shows only Acira credits). */
  local?: boolean
}

export interface UsageResponse {
  reports: UsageReport[]
}
