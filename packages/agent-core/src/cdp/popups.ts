// SPDX-License-Identifier: AGPL-3.0-only
// Popups and new tabs opened by an agent action (parity audit #4). A click on a target=_blank link, a window.open() from a
// button, a form with target=_blank: the browser opens a NEW tab and the agent, which only sees the tab it acted on, keeps
// looking at the old page. This watches an action and says which new tabs it caused, so the tool can hand them to the run.
//
// Attribution is deliberately strict, because the tab list also contains tabs the PERSON opens at the same moment and tabs of
// other runs; claiming one of those would give the agent a page it was never given. A new tab belongs to this action only when
//   (a) the host reports the acting tab as its opener (`openerTabId`, set from the browser's own tab model), or
//   (b) the acting page announced a window open (CDP Page.windowOpen) whose URL is the new tab's URL (or the new tab is
//       still blank and it is the only unmatched one).
// Anything else is ignored. The profile must also be the acting tab's: a popup never crosses profiles.

import type { BrowserHost, TabInfo } from '../contracts'
import type { ProtocolApi } from './protocol'

/** What a popup attribution needs from a tab (the host MAY add `openerTabId`; contracts v1 does not declare it). */
export type TabWithOpener = TabInfo & { openerTabId?: string }

export interface OpenedTab {
  tabId: string
  url: string
  title: string
  profileId: string
}

/** URL identity for matching a windowOpen URL to a tab URL: fragment-insensitive, trailing-slash-insensitive. */
export function sameUrl(a: string, b: string): boolean {
  const norm = (u: string): string => {
    try {
      const x = new URL(u)
      x.hash = ''
      return x.href.replace(/\/$/, '')
    } catch {
      return u
    }
  }
  return norm(a) === norm(b)
}

const isBlank = (url: string): boolean => url === '' || url === 'about:blank'

export interface PopupAttribution {
  /** Tabs that appeared since `before` that belong to the acting tab, in list order. */
  attributed: TabWithOpener[]
  /** Window opens announced by the page that have no tab yet (the tab may still be coming). */
  unmatchedOpens: number
}

/**
 * Pure attribution (unit-tested): which of `now` (not in `before`) were opened by `acting`.
 * `opens` = URLs the acting page announced through Page.windowOpen since the watch began.
 */
export function attributePopups(
  acting: TabInfo,
  before: ReadonlySet<string>,
  now: readonly TabWithOpener[],
  opens: readonly string[],
): PopupAttribution {
  const fresh = now.filter((t) => !before.has(t.tabId) && t.tabId !== acting.tabId && t.profileId === acting.profileId)
  const attributed: TabWithOpener[] = []
  const unclaimedOpens = [...opens]
  const rest: TabWithOpener[] = []
  for (const tab of fresh) {
    if (tab.openerTabId === acting.tabId) {
      attributed.push(tab)
      const i = unclaimedOpens.findIndex((u) => sameUrl(u, tab.url))
      if (i >= 0) unclaimedOpens.splice(i, 1)
    } else if (tab.openerTabId && tab.openerTabId !== acting.tabId) {
      // Someone else's popup (another page opened it): never ours.
    } else {
      rest.push(tab)
    }
  }
  const stillBlank: TabWithOpener[] = []
  for (const tab of rest) {
    const i = unclaimedOpens.findIndex((u) => sameUrl(u, tab.url))
    if (i >= 0) {
      attributed.push(tab)
      unclaimedOpens.splice(i, 1)
    } else if (isBlank(tab.url)) {
      stillBlank.push(tab)
    }
  }
  // A window.open() that has not navigated yet: exactly one blank tab and exactly one announced open that nothing matched.
  if (stillBlank.length === 1 && unclaimedOpens.length === 1) {
    attributed.push(stillBlank[0] as TabWithOpener)
    unclaimedOpens.pop()
  }
  return { attributed, unmatchedOpens: unclaimedOpens.length }
}

export class PopupWatch {
  private readonly opens: string[] = []
  private off?: () => void

  private constructor(
    private readonly host: BrowserHost,
    private readonly acting: TabInfo,
    private readonly before: Set<string>,
  ) {}

  /** Undefined when the host cannot list tabs (then nothing is watched and nothing is claimed). */
  static async start(host: BrowserHost, session: ProtocolApi, acting: TabInfo): Promise<PopupWatch | undefined> {
    let before: Set<string>
    try {
      before = new Set((await host.listTabs()).map((t) => t.tabId))
    } catch {
      return undefined
    }
    const watch = new PopupWatch(host, acting, before)
    try {
      watch.off = session.Page.on('windowOpen', (p: { url?: string }) => {
        watch.opens.push(String(p?.url ?? ''))
      })
    } catch {
      // No event (a transport without it): attribution by opener only.
    }
    return watch
  }

  /** window.open() calls the page announced so far. */
  get announced(): number {
    return this.opens.length
  }

  /**
   * The new tabs this action opened. Looks once straight away; keeps looking every 60 ms (up to waitMs) while the page
   * announced a window open that has no tab yet, and (up to graceMs) while nothing was found at all: the tab shows up a
   * moment after the click returns, and the caller only pays the grace for actions that can plausibly open one (a link).
   */
  async collect(opts: { waitMs: number; graceMs?: number; signal?: AbortSignal }): Promise<OpenedTab[]> {
    const started = Date.now()
    const hardDeadline = started + opts.waitMs
    const graceDeadline = started + (opts.graceMs ?? 0)
    let result: PopupAttribution = { attributed: [], unmatchedOpens: 0 }
    for (;;) {
      let now: TabWithOpener[] = []
      try {
        now = (await this.host.listTabs()) as TabWithOpener[]
      } catch {
        break
      }
      result = attributePopups(this.acting, this.before, now, this.opens)
      const waiting = result.unmatchedOpens > 0 || (result.attributed.length === 0 && Date.now() < graceDeadline)
      if (!waiting || Date.now() >= hardDeadline || opts.signal?.aborted) break
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    return result.attributed.map((t) => ({ tabId: t.tabId, url: t.url, title: t.title, profileId: t.profileId }))
  }

  dispose(): void {
    this.off?.()
    this.off = undefined
  }
}
