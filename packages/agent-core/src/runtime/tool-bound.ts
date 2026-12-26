// SPDX-License-Identifier: AGPL-3.0-only
// R101 DEMO-E (a real run hung 12 minutes inside one `tabs open` call after the browser's network part crashed): no tool call waits forever.
//
// The dispatcher (runtime/dispatcher.ts, the only caller of tool.run) hands every started call to boundCall(): when the call has not settled within its bound the STEP ends as a failed
// one with a plain result the model can act on, the call's own signal is aborted so a tool that listens stops, the run goes on, and the call stops counting as in flight (so the tab does not
// stay "busy" for a promise that never answers). The tool's own promise keeps running if it ignores the signal; whatever it returns later is thrown away.
//
// Honest about effects (runtime/model-messages.ts interrupted, dispatcher shapeResult): a call that may have changed something (effect 'write') ends as delivery 'unknown' (never success,
// never a silent retry: the model is told to look first); a read ends as 'not_sent'.
//
// The bounds are generous on purpose. Every CDP command already carries its own deadline (cdp/page-sessions.ts: 8 s input, 10 s screenshot, 20 s the rest) and a tool makes several, so a healthy
// call never meets this: it is the last line for a call that never comes back. References: openclaw's browser tool caps one interaction at 60 s and one wait at 120 s (extensions/browser/src/
// browser/act-policy.ts), its navigation at 20 s; Skyvern's page-load probe and nanobrowser's action wait are 30-90 s.

import type { ActionFacts, Delivery, ToolResult } from '../contracts'

const S = 1000
const M = 60 * S

/** Said once, in the next result of every run that was live when the shell reported the restart (BrowserHost.onNetworkRestart). */
export const NETWORK_RESTART_NOTE =
  "Note: the browser's network part restarted a moment ago. Your steps were paused until Acira had checked that its protections work again, then they went on. A page that was loading may be blank or incomplete and what it had in flight was lost; a step that was running at that moment may or may not have been carried out, so check the page before you repeat it. Take a fresh snapshot of each tab before the next change; reload a page that looks empty."

/** A tool that is not named below (a connector, a newer tool): generous, but never unbounded. */
export const DEFAULT_TOOL_BOUND_MS = 3 * M

type Bound = number | ((args: Record<string, unknown>) => number)

/** Longest `wait` the tool itself allows (tools/observe.ts MAX_WAIT_MS is 30 s; read from the arguments when the model asks for less or more). */
const waitBound: Bound = (args) => {
  const t = typeof args.timeout === 'number' ? args.timeout : typeof args.value === 'string' && args.for === 'time' ? Number(args.value) || 0 : 0
  return Math.max(60 * S, Math.min(t, 10 * M) + 45 * S)
}

/**
 * Per tool, in ms. Navigation / opening a tab: 30 s of its own waits (10 s usable-page wait + commit) + 45 s. Extraction and workers make model calls and run whole helper loops, a call that waits for a
 * person (request_user_help, request_security_code, sample_checkpoint) has its own timer (runtime/takeover.ts HELP_TIMEOUT_MS = 15 min), so its bound sits just past it.
 */
const TABLE: Readonly<Record<string, Bound>> = {
  tabs: 75 * S,
  navigate: 75 * S,
  search: 90 * S,
  snapshot: 60 * S,
  diff: 60 * S,
  read: 75 * S,
  grep: 60 * S,
  find_elements: 60 * S,
  screenshot: 45 * S,
  act: 90 * S,
  wait: waitBound,
  handle_dialog: 45 * S,
  dismiss_consent: 45 * S,
  grid_read: 2 * M,
  grid_write: 2 * M,
  download: 3 * M,
  upload: 3 * M,
  read_file: 60 * S,
  create_file: 60 * S,
  file_spec_help: 30 * S,
  history_search: 30 * S,
  bookmarks_search: 30 * S,
  read_output: 30 * S,
  set_progress: 30 * S,
  note: 30 * S,
  track: 30 * S,
  tally: 30 * S,
  extract: 4 * M, // a model call per page
  collect_pages: 11 * M, // runtime/extract-tools.ts COLLECT_MAX_MS is 10 min
  run_parallel: 9 * M, // runtime/workers.ts DEFAULT_WORKER_TIMEOUT_MS is 6 min per helper
  read_worker_result: 30 * S,
  request_user_help: 16 * M, // runtime/takeover.ts HELP_TIMEOUT_MS is 15 min
  request_security_code: 16 * M,
  sample_checkpoint: 16 * M,
}

/** How long this call may run, in ms. */
export function toolBoundMs(tool: string, args: unknown): number {
  const b = TABLE[tool]
  if (b === undefined) return DEFAULT_TOOL_BOUND_MS
  const record = args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  return typeof b === 'function' ? b(record) : b
}

/** The plain result of a call that passed its bound. `delivery` follows the call's effect: a write may have partly run, a read has sent nothing. */
export function boundResult(tool: string, facts: ActionFacts, ms: number): Extract<ToolResult, { ok: false }> {
  const secs = Math.round(ms / 1000)
  const delivery: Delivery = facts.effect === 'write' ? 'unknown' : 'not_sent'
  const lookFirst = facts.effect === 'write'
  const message =
    `The page did not answer within ${secs} s (${tool}); the browser's network part may have restarted. ` +
    (lookFirst
      ? 'Take a fresh snapshot or list the tabs to see whether the step took effect before doing anything else; if the page still does not answer, reload it once, then use another way (another page, a search, or tell the person what is left).'
      : 'Try again once; if it does not answer again, use another way (another page, a search, or tell the person what is left).')
  return { ok: false, delivery, code: 'timeout', message, retryable: true }
}

export interface BoundedCall {
  /** What the call returns (or throws), or the plain timeout result when the bound passes first. */
  result: Promise<ToolResult>
  /** Resolves when the call has settled OR its bound passed: the run's in-flight set drops it then (a call that never answers must not keep its tab busy). */
  settled: Promise<void>
  /** True once the bound passed before the call settled. */
  timedOut(): boolean
}

/**
 * Races `call` against its bound. On the bound: `abort()` runs once (the call's own signal), then the result is `onBound()`. A late settle of `call` is ignored (and its rejection swallowed:
 * nothing is waiting on it any more).
 */
export function boundCall(call: Promise<ToolResult>, ms: number, abort: () => void, onBound: () => ToolResult): BoundedCall {
  let timedOut = false
  let release!: () => void
  const settled = new Promise<void>((resolve) => {
    release = resolve
  })
  const result = new Promise<ToolResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true
      try {
        abort()
      } catch {
        /* a listener of the signal threw: the step still ends */
      }
      resolve(onBound())
      release()
    }, ms)
    ;(timer as { unref?: () => void }).unref?.()
    call.then(
      (value) => {
        clearTimeout(timer)
        if (!timedOut) resolve(value)
        release()
      },
      (error: unknown) => {
        clearTimeout(timer)
        if (!timedOut) reject(error)
        release()
      },
    )
  })
  return { result, settled, timedOut: () => timedOut }
}
