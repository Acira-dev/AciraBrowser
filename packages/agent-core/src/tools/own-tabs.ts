// SPDX-License-Identifier: AGPL-3.0-only
// Agent review F12 (17 Dec 2026): which tabs the AGENT opened itself. The tools read a tab's claim from TabInfo.claim, but the browser's own host never sets it (desktop/agent/
// browser-host.cjs infoOf: id, profile, address, title, visible, opener only); the run's claims live in the runtime's registry, which the tools only see through canUseTab. So in
// the app `tabs close` refused every tab ("was not opened by the agent"), also the agent's own, and `tabs open` never found the address already open in its own tab.
// The tools now remember the tabs they open themselves (tabs open, and the pop-ups an action opened that this step adopted as 'owned'), per host and run. A host that does put a
// claim on TabInfo (the test doubles) is believed first. A tab the agent did not open through these tools (the person's, a lent one) is never "own".

import type { BrowserHost, TabInfo, ToolContext } from '../contracts'
import type { PageSession } from '../cdp/page-sessions'

interface Own {
  runId: string
  workerId: string
}
const opened = new WeakMap<BrowserHost, Map<string, Own>>()

/** The tools opened this tab for this run (and worker). */
export function noteOwnTab(ctx: Pick<ToolContext, 'host' | 'runId' | 'workerId'>, tabId: string): void {
  if (typeof ctx.host !== 'object' || ctx.host === null) return // a stand-in context with no host: nothing to remember (never an error for the claim)
  let m = opened.get(ctx.host)
  if (!m) opened.set(ctx.host, (m = new Map()))
  if (m.size > 2_000) m.delete(m.keys().next().value as string) // ids are never reused; the oldest go first
  m.set(tabId, { runId: ctx.runId, workerId: ctx.workerId })
}

/** The agent opened this tab itself, for this run (`sameWorker`: for this very worker). */
export function isOwnTab(ctx: Pick<ToolContext, 'host' | 'runId' | 'workerId'>, tab: Pick<TabInfo, 'tabId' | 'claim'>, opts: { sameWorker?: boolean } = {}): boolean {
  if (tab.claim) return tab.claim.mode === 'owned' && (!opts.sameWorker || tab.claim.workerId === ctx.workerId)
  const own = typeof ctx.host === 'object' && ctx.host !== null ? opened.get(ctx.host)?.get(tab.tabId) : undefined
  return own !== undefined && own.runId === ctx.runId && (!opts.sameWorker || own.workerId === ctx.workerId)
}

/**
 * Agent review (the team's ruling, 17 Dec 2026, on finding F3): while the agent acts on a tab it opened itself, and the person has not typed or clicked in that tab, a page's
 * "Leave this page?" is answered "leave": the only unsaved changes are the agent's own typing. On any other tab (the person's, a lent one, or one the person worked in) the
 * answer stays "stay" (cdp/dialogs.ts). Returns the function that ends the permission (call it when the step ends).
 */
export function letOwnTabLeave(ctx: Pick<ToolContext, 'host' | 'runId' | 'workerId'>, tab: Pick<TabInfo, 'tabId' | 'claim'>, page: PageSession): () => void {
  if (!isOwnTab(ctx, tab)) return () => undefined
  const before = page.leaveOk
  const mine = (): boolean => !page.personTouched
  page.leaveOk = mine
  return () => {
    if (page.leaveOk === mine) page.leaveOk = before
  }
}
