// SPDX-License-Identifier: AGPL-3.0-only
// SPEED1: WHERE a tab was when the last step on it ended. A step that ends on a page (act, navigate) notes the address it saw; `extract` compares the tab's address with it before it spends a model call, and
// says so when the tab is on another page (real runs REAL35 / REAL36: a click reported the results page, the tab was back on the page the click came from 8 to 11 s later, and `extract` read that one
// without a word). Nothing here decides anything about policy: it only keeps the last address a step reported, per host object, run and tab, and compares host + path.
import type { ToolContext } from '../contracts'

type Scope = Pick<ToolContext, 'host' | 'runId'>

const MAX_RUNS = 40
const MAX_TABS = 40
const books = new WeakMap<object, Map<string, Map<string, string>>>()

/** host + path of an http(s) address: the page, not the query, the #fragment, the scheme, the trailing slash or the case of the host. Anything else: no page to compare. */
export function pageKey(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`
  } catch {
    return undefined
  }
}

/** The step on `tabId` ended with the tab on `url`. */
export function noteLanding(ctx: Scope, tabId: string, url: string | undefined): void {
  if (!url || !tabId || typeof ctx.host !== 'object' || ctx.host === null) return
  let runs = books.get(ctx.host)
  if (!runs) books.set(ctx.host, (runs = new Map()))
  let tabs = runs.get(ctx.runId)
  if (!tabs) {
    if (runs.size >= MAX_RUNS) runs.delete(runs.keys().next().value as string)
    runs.set(ctx.runId, (tabs = new Map()))
  }
  if (!tabs.has(tabId) && tabs.size >= MAX_TABS) tabs.delete(tabs.keys().next().value as string)
  tabs.set(tabId, url)
}

/** The address the last step on this tab reported (undefined = none). */
export function landingOf(ctx: Scope, tabId: string): string | undefined {
  if (typeof ctx.host !== 'object' || ctx.host === null) return undefined
  return books.get(ctx.host)?.get(ctx.runId)?.get(tabId)
}

/**
 * The tab is on `nowUrl`. Returns the address the last step reported when that is ANOTHER page (never when either is not an http(s) page, or nothing was noted). Either way the tab's present address is
 * noted afterwards: a second call on the same page goes ahead, and a page the tab moved to on its own is not refused again and again.
 */
export function landingMoved(ctx: Scope, tabId: string, nowUrl: string | undefined): string | undefined {
  const noted = landingOf(ctx, tabId)
  if (nowUrl) noteLanding(ctx, tabId, nowUrl)
  if (!noted) return undefined
  const a = pageKey(noted)
  const b = pageKey(nowUrl)
  return a && b && a !== b ? noted : undefined
}
