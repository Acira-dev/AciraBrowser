// SPDX-License-Identifier: AGPL-3.0-only
// openedTabs for act (parity audit #4): the new tabs an action opened, claimed into the run so the model can use them.
// Claiming goes through ToolContext.claimTab ('owned': the agent's own tab, closable, grouped with the run's tabs); the
// browser host (F) already caps popups per run and keeps them in the opener's profile, and this only ever claims tabs that
// cdp/popups.ts attributed to THIS action in THIS tab's profile (never a tab the person opened, never another run's).

import type { OpenedTab } from '../cdp/popups'
import type { TabInfo, ToolContext } from '../contracts'
import { noteOwnTab } from './own-tabs'

/** At most this many popups are claimed per action; a page that opens more is misbehaving (the host closes the rest at its cap). */
export const MAX_CLAIMED_PER_ACTION = 3

export interface ClaimedTab {
  tab: string
  url: string
  title: string
}

export interface ClaimResult {
  claimed: ClaimedTab[]
  /** Attributed popups that could not be claimed (cap per action, another run holds it, profile mismatch). */
  skipped: number
}

export function claimOpenedTabs(ctx: ToolContext, acting: TabInfo, opened: readonly OpenedTab[]): ClaimResult {
  const claimed: ClaimedTab[] = []
  let skipped = 0
  // R101 GOPEN: where the run judges page-opened tabs (ctx.judgePageOpenedTab), ONE window per step is adopted and only when it passes that judge; more than one: none (the page is misbehaving)
  const judged = typeof ctx.judgePageOpenedTab === 'function'
  for (const t of opened) {
    if (claimed.length >= MAX_CLAIMED_PER_ACTION || t.profileId !== acting.profileId || (judged && (opened.length !== 1 || !ctx.judgePageOpenedTab!(acting, { tabId: t.tabId, url: t.url })))) {
      skipped++
      continue
    }
    try {
      if (!ctx.canUseTab(t.tabId)) {
        ctx.claimTab(t.tabId, 'owned')
        noteOwnTab(ctx, t.tabId) // F12: a pop-up this step adopted is the agent's own tab
      }
      claimed.push({ tab: t.tabId, url: t.url, title: t.title })
    } catch {
      // Held by another task, or the registry refused: the tab simply stays out of this run.
      skipped++
    }
  }
  return { claimed, skipped }
}

/** Plain note for the result text (tab ids only: no page text). */
export function openedTabsNote(result: ClaimResult, actingTabId: string): string {
  if (result.claimed.length === 0) return ''
  const ids = result.claimed.map((t) => t.tab).join(', ')
  const n = result.claimed.length
  const host = (() => {
    try {
      return new URL(result.claimed[0]!.url).hostname
    } catch {
      return ''
    }
  })()
  const lead = n === 1 && host ? `The page opened a new tab ${ids} at ${host}` : `The action opened ${n} new tab${n === 1 ? '' : 's'} (${ids})`
  return `${lead}; ${n === 1 ? 'it is' : 'they are'} part of this task now (see openedTabs). The page you acted on is still tab ${actingTabId}.${
    result.skipped > 0 ? ` ${result.skipped} more could not be added.` : ''
  }`
}
