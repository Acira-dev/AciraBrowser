// SPDX-License-Identifier: AGPL-3.0-only
// Shared plumbing for the browser tools: tab resolution/scoping, result builders, the abort gate
// that implements "check ctx.signal before every CDP write", and error -> ToolErr mapping.

import type {
  ActionFacts,
  Delivery,
  TabInfo,
  ToolContext,
  ToolErr,
  ToolErrorCode,
  ToolOk,
  ToolResult,
} from '../contracts'
import {
  AbortedError,
  CdpToolError,
  type WriteGate,
} from '../cdp/errors'
import { describeHeld } from '../cdp/dialogs'
import { lastNeverLoaded, neverLoadedFor } from './tab-load'
import { type PageSession, pageSessionsFor } from '../cdp/page-sessions'

/**
 * R101 P3 (H4): the browser's safety lists flag the address the agent's step was heading for, and the shell cancelled the navigation. The step ends: nothing was sent, nothing may be
 * tried by another route, and the person decides. Returns undefined when nothing was flagged (or the host has no such list).
 */
export async function flaggedStop(ctx: ToolContext, tabId: string | undefined): Promise<ToolErr | undefined> {
  if (!tabId || typeof ctx.host.takeFlaggedNavigation !== 'function') return undefined
  let flagged: { url: string; host: string; source: string } | undefined
  try {
    flagged = await ctx.host.takeFlaggedNavigation(tabId)
  } catch {
    return undefined
  }
  if (!flagged) return undefined
  return err(
    'blocked_by_policy',
    `Acira stopped: the browser's safety list says ${flagged.host || 'this site'} is dangerous, so it was not opened. Nothing was sent. Do not try another route to it. Tell the person what you were trying to do and let them decide.`,
    'not_sent',
  )
}

export function ok<T>(data: T, delivery: Delivery = 'done'): ToolOk<T> {
  return { ok: true, delivery, data }
}

export function err(
  code: ToolErrorCode,
  message: string,
  delivery: Delivery = 'not_sent',
  retryable = false,
): ToolErr {
  return { ok: false, delivery, code, message, retryable }
}

/** Counts effectful CDP dispatches and aborts before the next one when the run was stopped. */
export interface Gate {
  gate: WriteGate
  /** Number of effectful dispatch groups that were allowed to start. */
  writes(): number
}

export function makeGate(signal: AbortSignal): Gate {
  let writes = 0
  return {
    gate: (kind = 'write') => {
      if (signal.aborted) throw new AbortedError()
      if (kind === 'write') writes++
    },
    writes: () => writes,
  }
}

/**
 * Maps anything thrown while running a tool onto a ToolErr. `writes` is the number of effectful CDP
 * dispatches that had started: zero means nothing reached the page ('not_sent'); otherwise the effect may
 * or may not have landed ('unknown') unless the tool is read-only.
 */
export function toToolErr(
  error: unknown,
  opts: { writes?: number; effect?: 'read' | 'write' } = {},
): ToolErr {
  const writes = opts.writes ?? 0
  const delivery: Delivery =
    opts.effect === 'read' || writes === 0 ? 'not_sent' : 'unknown'
  if (error instanceof AbortedError) {
    return err('cancelled', 'Stopped before the next browser action.', delivery)
  }
  if (error instanceof CdpToolError) {
    return err(error.code, error.message, delivery, error.retryable)
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/did not answer|timed out|timeout/i.test(message)) {
    return err('timeout', message, delivery, true)
  }
  if (/stale ref|unknown ref/i.test(message)) {
    return err('stale_ref', message, delivery)
  }
  if (/no node with given id|could not find node|element not found/i.test(message)) {
    return err('element_not_found', message, delivery)
  }
  return err('internal', message, delivery)
}

/** A tab as the model reads it in an error: its id and site only (a tab title is page text, never put into a tool error). */
function tabLabel(t: TabInfo): string {
  let host = ''
  try {
    host = new URL(t.url).host.replace(/[^A-Za-z0-9.:-]/g, '').slice(0, 60)
  } catch {
    host = ''
  }
  return host ? `${t.tabId} (${host})` : t.tabId
}

/**
 * R101 FIX-2: the ONE rule for a call that names no tab. The target is decided by the engine, never guessed:
 *  1. the worker's CURRENT tab (ToolContext.defaultTabId: the tab it most recently opened or acted on; its own tab wins over a lent one once it has one);
 *  2. no current tab yet: the worker's only usable tab (an ordinary one-tab task needs no tab id);
 *  3. the current tab is gone, or several tabs are usable and none was acted on: an error that asks the model to name the tab. The person's visible tab is never a fallback.
 * `usable` is already limited to this run's and this worker's tabs (ToolContext.canUseTab).
 */
/** EXTRACT4: what `read` answers when its selector matches nothing (or only elements with no text): never "(empty)", the page itself may be full. `extract` knows this text and reads the whole page instead. */
export const READ_NO_MATCH_TEXT = 'Nothing was read: no element on this page matches the selector (or the matches hold no text). Read without a selector, or use one you saw in a read of this page.'

export function pickDefaultTab(ctx: ToolContext, usable: readonly TabInfo[]): { tabId: string } | { error: string } {
  const current = ctx.defaultTabId?.()
  const list = usable.map(tabLabel).join(', ')
  if (current) {
    if (usable.some((t) => t.tabId === current)) return { tabId: current }
    return {
      error: `The tab you were working in (${current.slice(0, 40)}) is no longer open, so Acira does not pick another one for you. ${
        usable.length > 0 ? `Tabs you can use now: ${list}. Pass the "tab" id of the one you mean (see the tabs tool, action "list").` : 'No tab is open for this task: open one with the tabs tool (action "open").'
      }`,
    }
  }
  if (usable.length === 1) return { tabId: usable[0].tabId }
  if (usable.length === 0) return { error: 'No tab is available to this task. Open one with the tabs tool (action "open").' }
  return { error: `Several tabs are available (${list}) and you have not worked in any of them yet, so Acira does not guess. Pass the "tab" id of the one you mean (see the tabs tool, action "list").` }
}

/** Resolves the tab a call targets and enforces the "claimed tabs only" rule. Throws CdpToolError. */
export async function requireTab(
  ctx: ToolContext,
  requested?: string,
): Promise<TabInfo> {
  let tabId = requested
  if (!tabId) {
    const picked = pickDefaultTab(ctx, (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId)))
    if ('error' in picked) throw new CdpToolError('invalid_args', picked.error)
    tabId = picked.tabId
  }
  if (!ctx.canUseTab(tabId)) {
    throw new CdpToolError(
      'page_not_in_task',
      `Tab ${tabId} is not part of this task. Only tabs opened or attached for this task can be used; tab ids from earlier messages are stale, so call the tabs tool (action "list") for the current ones. Do not ask the user for a tab id.`,
    )
  }
  const tab = await ctx.host.getTab(tabId)
  if (!tab) {
    throw new CdpToolError('element_not_found', `Tab ${tabId} no longer exists.`)
  }
  return tab
}

/**
 * Tab + live CDP session for it (lease acquired lazily). Throws CdpToolError.
 * While a confirm()/prompt() is held on the tab (parity #5) the page is frozen and every CDP call would hang, so every
 * tool refuses with page_busy except handle_dialog (`allowDialog`).
 */
export async function requirePage(
  ctx: ToolContext,
  requested?: string,
  opts: { allowDialog?: boolean; /** TABLOAD: navigate / reload may still run on a tab whose page never loaded (they are the way to try again). */ allowUnloaded?: boolean } = {},
): Promise<{ tab: TabInfo; page: PageSession }> {
  // TABLOAD: a tab whose page never loaded answers at once with the plain reason (no 15 s timeout for every call), also after the agent closed it
  const unloaded = opts.allowUnloaded || !requested ? undefined : neverLoadedFor(ctx.host, requested)
  if (unloaded) throw new CdpToolError('navigation_failed', unloaded)
  let tab: TabInfo
  try {
    tab = await requireTab(ctx, requested)
  } catch (error) {
    // no tab left to act on, and the page this run opened never loaded (its tab was closed): say that, not "open a tab"
    const last = !requested && !opts.allowUnloaded ? lastNeverLoaded(ctx) : undefined
    if (last && error instanceof CdpToolError && error.code === 'invalid_args') throw new CdpToolError('navigation_failed', last)
    throw error
  }
  const unloadedDefault = opts.allowUnloaded || requested ? undefined : neverLoadedFor(ctx.host, tab.tabId)
  if (unloadedDefault) throw new CdpToolError('navigation_failed', unloadedDefault)
  const page = await pageSessionsFor(ctx.host).get(tab.tabId)
  const held = page.dialogGate?.pending
  if (held && !opts.allowDialog) throw new CdpToolError('page_busy', describeHeld(held), true)
  return { tab, page }
}

export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    return parsed.origin === 'null' ? `${parsed.protocol}` : parsed.origin
  } catch {
    return undefined
  }
}

/** Base facts every tool fills from the host (tab, profile, current URL), never from the model. */
export function baseFacts(
  tool: string,
  kind: ActionFacts['kind'],
  effect: ActionFacts['effect'],
  tab?: TabInfo,
): ActionFacts {
  return {
    tool,
    kind,
    effect,
    ...(tab
      ? {
          tabId: tab.tabId,
          profileId: tab.profileId,
          url: tab.url,
          origin: originOf(tab.url),
        }
      : {}),
  }
}

export const delay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })

export type { ToolResult }
