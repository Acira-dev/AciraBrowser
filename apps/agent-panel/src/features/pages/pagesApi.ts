// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26.4 (B6): the agent view's side of Acira's own pages. Every action goes to main through shell.expand {pages:{action, ...}} (panel.cjs `pages`),
// which acts only on Acira's pages and tabs a run holds, of this window. Nothing here can reach the person's other tabs.
import { ipc } from '../../ipc/client'
import type { RunView } from '../../state/runs'
import { showToast } from '../../state/app'

import { tr } from '../../ui/tr'
export interface PageRow { tabId: string; runId: string; url: string; title: string; seen: boolean; kept: boolean; open: boolean }

async function pages<T>(request: Record<string, unknown>): Promise<T | null> {
  try {
    const out = await ipc().invoke<{ ok?: boolean; result?: T | null }>('shell.expand', { pages: request })
    return out && out.result !== undefined ? (out.result ?? null) : null
  } catch {
    return null
  }
}

/** The live card's picture (masked, small), or null when it cannot be taken. */
export async function capturePage(tabId: string): Promise<string | null> {
  const r = await pages<{ image?: string | null }>({ action: 'capture', tabId })
  return r && typeof r.image === 'string' && r.image.startsWith('data:image/') ? r.image : null
}
export const watchBeside = (tabId: string) => pages<{ ok: boolean }>({ action: 'watch', tabId })
export const chatOnly = () => pages<{ ok: boolean }>({ action: 'chatOnly' })
export const switchToPage = (tabId: string) => pages<{ ok: boolean }>({ action: 'switch', tabId })
export const keepAsTab = (tabId: string) => pages<{ ok: boolean }>({ action: 'keep', tabId })
export const reopenPage = (tabId: string) => pages<{ ok: boolean }>({ action: 'reopen', tabId })
export const closeAciraPages = (runIds: string[]) => pages<{ closed: number }>({ action: 'closeAll', runIds })
export async function listPages(runIds: string[]): Promise<PageRow[]> {
  const r = await pages<{ pages?: PageRow[] }>({ action: 'list', runIds })
  return Array.isArray(r?.pages) ? r!.pages.filter(p => p && typeof p.tabId === 'string' && /^https?:\/\//i.test(String(p.url))) : []
}
/** DSNB13c (REAL51): the "Tabs Acira used" row of a task is asked for while the task works, so it is THERE in the frame the task ends in. Asked only at the end it arrived a moment later (an IPC round) and pushed the answer down a row
 *  in the middle of the end's one movement. The list is the newest page first, as the row shows it. */
const known = new Map<string, PageRow[]>()
export const knownPages = (runId: string): PageRow[] => known.get(runId) ?? []
export const rememberPages = (runId: string, rows: PageRow[]): void => { known.set(runId, rows) }
export function prefetchPages(runId: string): void { void listPages([runId]).then(list => rememberPages(runId, list.slice().reverse())) }
/** "Open the page" (a sign-in, 2FA or CAPTCHA step the run stopped before): the page beside the chat, focused; selected outright in a narrow window. */
export async function openPage(tabId: string): Promise<unknown> {
  return pages<{ ok: boolean }>({ action: 'open', tabId })
}
/**
 * SHOP6: "Open <site>" on the refusal line of a FINISHED task: the task's tab when it still exists and is still on that site, else the person's own new tab on the address the task tried; the chat beside it either way
 * (panel.cjs openSiteTab, which also checks the address). Answers the tab it opened or selected.
 */
export async function openSiteTab(args: { site: string; url: string; tabId?: string }): Promise<{ ok: boolean; tabId?: string } | null> {
  return pages<{ ok: boolean; tabId?: string }>({ action: 'openSite', ...args })
}
export const takeOver = (runId: string, tabId: string) => ipc().invoke('takeover.start', { runId, tabId }).catch(() => undefined)

/** The host a person recognises ("shop.example"), never the full address. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** The web page the run is acting on now: the tab of its latest step that it still holds, else the last web tab it holds. */
export function actedOnTab(run: RunView | undefined, webTabs: ReadonlySet<string>): string | undefined {
  if (!run) return undefined
  const held = (id: string | undefined): id is string => !!id && !!run.tabs[id] && webTabs.has(id)
  // FOLLOW: the run's working tab (the tab of its latest action or tab open) is THE tab: the card never shows the page the run left. Not a web page yet (a tab just opened): no card, never the old page.
  if (run.workingTab && run.tabs[run.workingTab]) return held(run.workingTab) ? run.workingTab : undefined
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const item = run.timeline[i]!
    if (item.kind === 'step' && held(item.step.tabId)) return item.step.tabId
  }
  const ids = Object.keys(run.tabs).filter(held)
  return ids[ids.length - 1]
}

// Closing the Acira tab closes a view, never a chat: the first time, the next Acira view says it once (panel.cjs sends {type:'pages-hint'}).
let installedOn: unknown = null
export function installPagesHint(): void {
  const client = ipc()
  if (installedOn === client) return
  installedOn = client
  client.onShell(message => {
    if ((message as { type?: string }).type === 'pages-hint') showToast(tr("pn.pages.pagesApi.theChatIsStillIn"))
  })
}
// after the app's own start (dev mode installs its mock bridge first)
if (typeof window !== 'undefined') setTimeout(installPagesHint, 0)
