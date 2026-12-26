// SPDX-License-Identifier: AGPL-3.0-only
// Replaces BrowserOS tabs/windows/tab-groups tools (which used the fork-only Browser.* CDP domain) with a
// BrowserHost-backed tabs tool. Scope rules: only tabs claimed for this task are listed or usable; new tabs are
// opened in the profile of the task's existing tabs (never another profile) and claimed as 'owned'; only owned
// tabs can be closed (a borrowed tab is the user's).

import { z } from 'zod'
import { CdpToolError } from '../cdp/errors'
import { isAnsweredWithFile } from '../cdp/navigation'
import { detectHumanCheckOnPage } from '../cdp/human-check'
import { QUICK_SETTLE_NETWORK_MS, STILL_LOADING_NOTE, waitForInteractive } from '../cdp/interactive-wait'
import { type PageSession, pageSessionsFor } from '../cdp/page-sessions'
import { consentHint } from '../cdp/consent'
import { detectPdfTab, PDF_TAB_NOTE } from '../cdp/pdf'
import type { ActionKind, AciraTool, TabInfo, ToolContext } from '../contracts'
import { baseFacts, err, flaggedStop, ok, requireTab, toToolErr } from './common'
import { scrubFor } from './secrets'
import { budgetsFor } from './budgets'
import { readWhenRendered } from './ready-read'
import { presentFreshSnapshot } from './snapshot-present'
import { needsRendererInitiator } from './nav-initiator'
import { lenientAbsoluteUrl, parseWebUrl } from './url'
import { loadWithRetry, refusedRepeatOpen, reportNeverLoaded, siteOfAddress, tabClosedWhileLoading } from './tab-load'
import { isOwnTab, noteOwnTab } from './own-tabs'
import { looksLikeSkeleton, movedToOtherSiteNote, STILL_FILLING_NOTE, waitForMoveOn, waitForSelfCheck } from './self-check'

const schema = z
  .object({
    action: z.enum(['list', 'open', 'close', 'switch']),
    tab: z.string().optional().describe('Tab id (close, switch).'),
    url: z.string().max(4096).optional().describe('http(s) URL for action "open".'),
    background: z.boolean().optional().describe('open: keep the new tab in the background (default true).'),
  })
  .strict()

const KIND: Record<z.infer<typeof schema>['action'], ActionKind> = {
  list: 'tabs',
  open: 'tab_open',
  close: 'tab_close',
  switch: 'tab_switch',
}

async function usableTabs(ctx: ToolContext): Promise<TabInfo[]> {
  return (await ctx.host.listTabs()).filter((t) => ctx.canUseTab(t.tabId))
}

/**
 * Profile for a new tab: ALWAYS the run's home profile, never the profile of whatever tab the run happens to own (a run that
 * was granted a Work account and owns a Work tab must not start opening unrelated pages in Work). Another profile is reachable
 * only through the explicit, grant-checked open_account_tab, never through this tool. The home profile comes from the runtime
 * (`ToolContext.homeProfileId`, set by the dispatcher from the run's context); without it the window the user is in
 * (`host.activeProfileId()`) stands in. Restricted (private/Tor/secured) profiles are never used.
 */
async function profileForNewTab(
  ctx: ToolContext,
  tabs: TabInfo[],
): Promise<{ profileId: string; afterTabId?: string }> {
  const declared = (ctx as ToolContext & { homeProfileId?: string }).homeProfileId
  const profiles = await ctx.host.listProfiles()
  const candidates = [declared, await ctx.host.activeProfileId()]
  let home: string | undefined
  for (const id of candidates) {
    if (id && profiles.some((p) => p.profileId === id && !p.restricted)) {
      home = id
      break
    }
  }
  if (!home) throw new CdpToolError('internal', 'No browser profile is available for the agent.')
  // Keep the tab strip tidy: open next to one of the run's tabs in that same profile, when there is one.
  const anchor =
    tabs.find((t) => t.profileId === home && t.claim?.workerId === ctx.workerId) ??
    tabs.find((t) => t.profileId === home)
  return { profileId: home, ...(anchor ? { afterTabId: anchor.tabId } : {}) }
}

/** DEMO-C2: two web addresses name the same page: same origin, same path (a trailing slash does not matter), same query; the #fragment only when the requested address has one. */
export function sameAddress(open: string, wanted: string): boolean {
  try {
    const a = new URL(open)
    const b = new URL(wanted)
    if (a.protocol !== b.protocol || a.host !== b.host || a.search !== b.search) return false
    if (a.pathname.replace(/\/+$/, '') !== b.pathname.replace(/\/+$/, '')) return false
    return b.hash === '' || a.hash === b.hash
  } catch {
    return false
  }
}

const HOLDING_PAGE_RE = /\/acira-agent-inert/
/** PAR1: a helper works in the background and never takes the visible tab (the person is looking at it). The plain sentence it is told. */
export const HELPER_SWITCH_REFUSED =
  'A helper works on its own background tab and cannot bring a tab to the front, because the person is looking at the page in front. Do not switch: every tool takes a tab id, so read and act on your tab directly.'
export const tabsTool: AciraTool<z.infer<typeof schema>> = {
  name: 'tabs',
  description:
    'Manage this task\'s tabs. list: tabs you can use (id, title, URL). open: open an http(s) URL in a new background tab you own. close: close a tab you opened. switch: bring a tab to the foreground (rarely needed, and only for the lead agent: a helper\'s switch is refused; the other tools work on background tabs). Never open several tabs just to take turns on them as if they were helpers: that is slower than one tab; for work that really splits, use run_parallel when you have it.',
  inputSchema: schema,
  effect: 'write',
  async facts(ctx, args) {
    // PAR1: refused before anything is looked at or asked: a helper has no use for the foreground
    if (args.action === 'switch' && ctx.workerId !== 'root') throw new CdpToolError('blocked_by_policy', HELPER_SWITCH_REFUSED)
    const kind = KIND[args.action]
    if (args.action === 'list') {
      return baseFacts('tabs', kind, 'read')
    }
    if (args.action === 'open') {
      if (!args.url) throw new CdpToolError('invalid_args', 'tabs open: "url" is required.')
      const tabs = await usableTabs(ctx)
      const { profileId } = await profileForNewTab(ctx, tabs)
      return {
        ...baseFacts('tabs', kind, 'write'),
        profileId,
        destinationUrl: lenientAbsoluteUrl(args.url),
      }
    }
    if (!args.tab) throw new CdpToolError('invalid_args', `tabs ${args.action}: "tab" is required.`)
    const tab = await requireTab(ctx, args.tab)
    return baseFacts('tabs', kind, args.action === 'switch' ? 'read' : 'write', tab)
  },
  async run(ctx, args) {
    // Effectful host calls started (so a failure after one reports delivery 'unknown', before any 'not_sent').
    let dispatched = 0
    try {
      if (args.action === 'list') {
        const tabs = await usableTabs(ctx)
        if (tabs.length === 0) return ok({ text: 'No tabs are attached to this task.', tabs: [] })
        // R101 FIX-2: the model sees which tab a call with no tab goes to
        const current = ctx.defaultTabId?.()
        const lines = tabs.map(
          (t) =>
            `${t.tabId} | ${t.title || '(untitled)'} | ${t.url}${t.visible ? ' | visible' : ' | background'}${
              t.claim ? ` | ${t.claim.mode}` : isOwnTab(ctx, t) ? ' | owned' : '' // F12: the browser's tab list carries no claim
            }${t.tabId === current ? ' | current' : ''}`,
        )
        return ok({
          text: lines.join('\n'),
          tabs: tabs.map((t) => ({ tab: t.tabId, url: t.url, visible: t.visible, ...(t.tabId === current ? { current: true } : {}) })),
        })
      }

      if (args.action === 'open') {
        if (!args.url) return err('invalid_args', 'tabs open: "url" is required.')
        const url = parseWebUrl(args.url).href
        const tabs = await usableTabs(ctx)
        // DEMO-C2: an address one of THIS worker's own tabs already holds is that tab (same id, same content summary below): no duplicate. Only tabs the agent opened for this worker count (usableTabs is the lease rule: a helper never sees the lead's tabs, the lead never a helper's).
        const same = tabs.find((t) => isOwnTab(ctx, t, { sameWorker: true }) && sameAddress(t.url, url)) // F12: the browser's tab list carries no claim; the tabs this tool opened are known here
        // TABLOAD: an address that did not load twice in this run is not opened a third time (the same plain sentence, nothing tried)
        const repeated = same ? undefined : refusedRepeatOpen(ctx, url)
        if (repeated) return err('navigation_failed', repeated, 'not_sent')
        const { profileId, afterTabId } = same ? { profileId: same.profileId } : await profileForNewTab(ctx, tabs)
        if (ctx.signal.aborted) return err('cancelled', 'Stopped before opening the tab.')
        if (!same) dispatched++
        // R101 P3 (V19): an address the person did not type opens like a link on a page would (see tools/nav-initiator.ts): the tab starts blank and the page is entered from there.
        // R101 SEC-L2a: the browser has no blank web tab, so the shell starts the tab on the agent layer's own inert page (desktop/agent/inert-page.cjs) when asked for about:blank.
        let fromRenderer = !same && needsRendererInitiator(url, undefined, ctx.userMessages?.() ?? [], ctx.siteNamed)
        // R101 amzfix: ONE opening sequence for every new tab: the tab starts on the agent layer's holding page, that page commits, the sessions attach (`begin` below gets the page's session), THEN the address is requested. An address the person
        // named is still a browser-initiated navigation (Page.navigate: `Sec-Fetch-Site: none`, no referrer; see nav-initiator.ts), only issued after the holding page, not while the debugger and observers attach to a navigation already in flight
        // (a 1-in-12 stall on the real site: response complete, navigation never committed). `holding` = the tab started on the holding page.
        let holding = !same && (fromRenderer || ctx.host.armLoad !== undefined) // a host that cannot watch a load (no armLoad) keeps the direct open for an address the person named
        // UX3 a2: a helper's tab always opens in the background (whatever it asked: the person is looking at the page in front) and the shell is told whose tab it is
        const helperOpen = ctx.workerId !== 'root'
        const openOptions = { profileId, background: helperOpen ? true : args.background ?? true, ...(afterTabId ? { afterTabId } : {}), ...(helperOpen ? { workerId: ctx.workerId } : {}) }
        let opened: TabInfo | undefined = same
        if (!same) ctx.twinAhead?.(url) // TWIN2: the cookie-less twin of the address starts now, beside the tab opening and the page load
        if (holding) {
          try {
            opened = await ctx.host.openTab({ url: 'about:blank', ...openOptions })
          } catch (error) {
            // R101 land4: a browser that cannot create a blank web tab (Acira's own tab.new refuses about:blank and has no blank web tab) refuses BEFORE anything opens: the tab is then opened on the
            // address as before (browser-initiated). Only that refusal falls back; Stop, the tab limit and every other error stay errors. `navigate` on a page keeps the renderer-initiated rule.
            if (ctx.signal.aborted || (error as { code?: unknown } | null)?.code !== 'navigation_failed') throw error
            // R101 smallfix (AMZFIX): the direct open is a typed address (Sec-Fetch-Site none, Strict cookies). Only an address the person wrote may fall back to it; for any other address a refused
            // holding start is a plain failure, nothing is opened.
            if (fromRenderer) return err('navigation_failed', 'The browser could not start a new tab for this address safely, so nothing was opened. Try again, or open the page yourself.', 'not_sent')
            fromRenderer = false
            holding = false
          }
        }
        if (!opened) opened = await ctx.host.openTab({ url, ...openOptions })
        const sameNote = same ? ' (this address was already open in this tab; no new tab was opened)' : ''
        let documentStatus: number | undefined
        ctx.claimTab(opened.tabId, 'owned') // for the tab that already held the address: this worker's existing claim; it becomes the current tab again
        noteOwnTab(ctx, opened.tabId) // F12
        if (!same) {
          // TABLOAD: the truth comes from the tab (did a navigation COMMIT?), not from the tool's own wait. One retry of the very same address, then a plain failure; the tab the agent opened is closed.
          const openedId = opened.tabId
          const begin = async (signal: AbortSignal) => (await pageSessionsFor(ctx.host).get(openedId)).nav.goto(url, undefined, signal, fromRenderer ? { fromRenderer: true, replace: true } : undefined)
          // R101 green (item 6): a navigation that THROWS (refused / blocked by the safety engine: a definitive refusal is not retried) leaves no tab the agent created on the holding page
          // F8: a file address becomes a download in the new tab (any download it begins is this one): the wait ends at once, the address is never sent twice
          const fileAnswered = (): boolean => (pageSessionsFor(ctx.host).peek?.(openedId)?.downloads?.length ?? 0) > 0
          const loaded = await loadWithRetry(ctx, openedId, url, begin, { fresh: !holding, resend: true, fileAnswered }).catch(async (error: unknown) => {
            try { pageSessionsFor(ctx.host).release(openedId) } catch { /* released with the tab */ }
            try { await ctx.host.closeTab(openedId) } catch { /* already gone */ }
            throw error
          })
          documentStatus = loaded.loaded ? loaded.value?.documentStatus : undefined
          if (!loaded.loaded) {
            const flagged = await flaggedStop(ctx, openedId)
            if (!flagged && loaded.gone) { // F10: the person closed the new tab while it loaded: said plainly, nothing remembered against the address
              try { pageSessionsFor(ctx.host).release(openedId) } catch { /* released with the tab */ }
              return err('element_not_found', tabClosedWhileLoading(openedId, loaded.site), 'unknown')
            }
            const sentence = flagged ? undefined : reportNeverLoaded(ctx, openedId, url, loaded.site, loaded.error, loaded.status !== undefined ? { status: loaded.status } : {})
            try { pageSessionsFor(ctx.host).release(openedId) } catch { /* released with the tab */ }
            try { await ctx.host.closeTab(openedId) } catch { /* already gone */ }
            return flagged ?? err('navigation_failed', sentence ?? '', 'not_sent')
          }
        }
        // R101 green (item 6, RULED 29 Nov 2026 by the team): a tab THIS open created that no site document ever committed in (the navigation was refused, blocked or failed: it still shows the agent's holding page)
        // is closed and released here, never left blank for the person. A tab that already existed (`same`) or that was lent is never touched: only the tab created above.
        if (!same && holding) {
          const now = (await usableTabs(ctx).catch(() => [] as TabInfo[])).find((t) => t.tabId === opened!.tabId)
          if (now && HOLDING_PAGE_RE.test(now.url)) {
            const flaggedHere = await flaggedStop(ctx, opened.tabId)
            const sentence = flaggedHere ? undefined : reportNeverLoaded(ctx, opened.tabId, url, siteOfAddress(url), 'blocked_or_failed')
            try { pageSessionsFor(ctx.host).release(opened.tabId) } catch { /* released with the tab */ }
            try { await ctx.host.closeTab(opened.tabId) } catch { /* already gone */ }
            return flaggedHere ?? err('navigation_failed', sentence ?? '', 'not_sent')
          }
        }
        // the holding page is not part of the tab's history (Back never lands on it): only a browser-initiated entry needs it dropped (a renderer-initiated one replaced it already)
        if (holding && !fromRenderer) await ctx.host.dropHoldingPage?.(opened.tabId).catch(() => undefined)
        const flagged = await flaggedStop(ctx, opened.tabId)
        if (flagged) {
          if (!same) { try { pageSessionsFor(ctx.host).release(opened.tabId) } catch { /* released with the tab */ } try { await ctx.host.closeTab(opened.tabId) } catch { /* already gone */ } } // R101 green: a flagged address leaves no tab the agent created
          return flagged
        }
        // Save the model a step: wait for the page and return its title, URL and a compact outline (same as navigate).
        let finalUrl = holding ? url : opened.url || url
        let title = opened.title
        let withheldText: string | undefined
        let outline = ''
        let stats: unknown
        let humanCheck: unknown
        let consent: Awaited<ReturnType<typeof consentHint>>
        let stillLoading = false
        let movedNote = ''
        try {
          const page = await pageSessionsFor(ctx.host).get(opened.tabId)
          stillLoading = !(await waitForPageLoaded(page, ctx.signal, undefined, ctx.quickSettle === true))
          const pdfTab = await detectPdfTab(page)
          if (pdfTab) {
            return ok({
              text: `${same ? 'Tab' : 'Opened tab'} ${opened.tabId}: ${JSON.stringify(opened.title || '(untitled)')} ${pdfTab.url}${sameNote}\n${PDF_TAB_NOTE}`,
              tab: opened.tabId,
              url: pdfTab.url,
              title: opened.title,
              pdf: true,
            })
          }
          let snap = await readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: !stillLoading })
          // REVIEW H2: a "Just a moment..." page that checks the browser by itself is waited for (bounded), then the page is read again; a check that needs a person is handed back as before
          const checked = await waitForSelfCheck(page, ctx.signal, snap.text)
          const moved = checked ? undefined : await waitForMoveOn(page, ctx.signal, snap.text)
          if (moved && !moved.sameSite) movedNote = movedToOtherSiteNote(moved.to) // another site: not read here (its first look goes through the engine's own checks)
          else if (checked || moved) snap = await readWhenRendered(page, () => page.observer.snapshot(), { signal: ctx.signal, expectContent: true })
          if (!movedNote && looksLikeSkeleton(snap.text)) movedNote = STILL_FILLING_NOTE
          const shown = presentFreshSnapshot(page, { ...snap, text: scrubFor(ctx.host, snap.text) }, { maxTokens: budgetsFor(ctx).openTab })
          finalUrl = snap.url
          withheldText = snap.withheldText
          title = (await ctx.host.getTab(opened.tabId))?.title ?? title
          outline = `${stillLoading ? `\n${STILL_LOADING_NOTE}` : ''}${movedNote}\n${shown.text}`
          stats = shown.stats
          const hc = await detectHumanCheckOnPage(page)
          if (hc.blocking) humanCheck = hc
          consent = await consentHint(page)
        } catch {
          outline = '\n(The page could not be read yet; take a snapshot of it.)'
        }
        return ok({
          text: `${same ? 'Tab' : 'Opened tab'} ${opened.tabId}: ${JSON.stringify(title || '(untitled)')} ${finalUrl}${sameNote}${outline}`,
          tab: opened.tabId,
          url: finalUrl,
          title,
          ...(withheldText ? { withheldText } : {}), // LEFT1: scanned by the runtime, stripped before the model
          ...(same ? { reused: true } : {}),
          ...(stats ? { stats } : {}),
          ...(stillLoading ? { loading: true } : {}),
          ...(documentStatus !== undefined && documentStatus >= 400 ? { httpStatus: documentStatus } : {}), // SPEED1
          ...(humanCheck ? { humanCheck } : {}),
          ...(consent ?? {}),
        })
      }

      const tab = await requireTab(ctx, args.tab)
      if (args.action === 'close') {
        if (!isOwnTab(ctx, tab)) { // F12: before, the claim was read from the browser's tab list, which never has one: every close was refused
          return err(
            'blocked_by_policy',
            `Tab ${tab.tabId} was not opened by the agent, so it cannot be closed.`,
          )
        }
        if (ctx.signal.aborted) return err('cancelled', 'Stopped before closing the tab.')
        pageSessionsFor(ctx.host).release(tab.tabId)
        dispatched++
        await ctx.host.closeTab(tab.tabId)
        return ok({ text: `Closed tab ${tab.tabId}.` })
      }

      if (ctx.workerId !== 'root') return err('blocked_by_policy', HELPER_SWITCH_REFUSED, 'not_sent') // PAR1: also here, whoever calls run() without facts first
      if (ctx.signal.aborted) return err('cancelled', 'Stopped before switching tabs.')
      dispatched++
      await ctx.host.activateTab(tab.tabId)
      return ok({ text: `Tab ${tab.tabId} is now in the foreground.`, tab: tab.tabId })
    } catch (error) {
      // F8: the address was a file: the browser took it as a download; the new tab (blank) was closed above. Not a page that never loaded, and not an error to retry.
      if (isAnsweredWithFile(error)) return ok({ text: `${error.message} No tab was kept for it (it would have stayed blank).` }, 'done')
      return toToolErr(error, { writes: dispatched })
    }
  },
}

/** R101 CARD6: never waits past `ms` for a promise (a call into a wedged renderer may never answer); `fallback` is what the wait yields then. */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), Math.max(50, ms))
    p.then((v) => { clearTimeout(t); resolve(v) }, () => { clearTimeout(t); resolve(fallback) })
  })
}

/**
 * Waits (up to ~10 s) until the new tab shows an http(s) page that is USABLE (past DOMContentLoaded, quiet DOM, no script/XHR in
 * flight: parity #6) instead of fully loaded; an error page also ends the wait. False when the cap passed first.
 */
export async function waitForPageLoaded(page: PageSession, signal: AbortSignal, capMs = 10_000, quick = false): Promise<boolean> {
  const deadline = Date.now() + capMs
  // R101 CARD6 (real Amazon, own9: the new-tab call never returned and the run sat for 3.5 minutes until the time limit): the 10 s cap also bounds every call into the page, which may never answer
  const got = await within(page.getSession(), capMs, undefined)
  if (!got) return false
  const { session } = got
  while (Date.now() < deadline && !signal.aborted) {
    const href = await within(Promise.resolve(session.Runtime.evaluate({ expression: 'location.href', returnByValue: true })).then((r: any) => String(r?.result?.value ?? '')), deadline - Date.now(), '')
    if (/^chrome-error:/.test(href)) return true
    if (/^https?:/.test(href)) {
      const left = Math.max(500, deadline - Date.now())
      return (await waitForInteractive(page, { signal, maxMs: left, ...(quick ? { networkMaxMs: QUICK_SETTLE_NETWORK_MS } : {}) })).settled // SPEED1: a page of a read-only walk is usable when its text rests (see interactive-wait.ts)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}
