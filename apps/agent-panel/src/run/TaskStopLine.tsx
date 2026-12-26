// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (journey GB-4): a task that was handed to the person because of a guard says so in the THREAD, in one plain line, in their language. It used to be a row
// inside the work log's fold, which closes when the run ends: the hand-over was in the run's record but nobody could read it. The line is drawn from the run's own notice
// (core: runtime/dispatcher.ts signInHandOver), never from model text.
import { ShieldCheck } from '@/ui/icons'
import { tr } from '../ui/tr'
import { ipc } from '../ipc/client'
import { useState } from 'react'
import { activeTab, appStore, patchPrefs, useApp } from '../state/app'
import { openPage, openSiteTab } from '../features/pages/pagesApi'
import type { RunView } from '../state/runs'
import { noticeText } from './WorkLog'

/**
 * The notices that say a guard changed the task, kept in the thread: the sign-in limit (a second failed sign-in handed the task over) and a site whose pages stayed on this computer
 * (journey GB-5: "Pages from <site> stayed on this computer. <model> did not read them."). The card of a model that cannot be replaced (notice.content_stop) is the error card.
 */
const STOP_NOTICES = new Set(['notice.signin_limit', 'notice.content_local', 'notice.kill_paused', 'notice.network_restored', 'notice.network_unproven', 'notice.page_never_loaded', 'notice.site_refusing', 'guard.away', 'guard.back', 'guard.checking', 'guard.credits_out'])
/** FIX-1 (journey GAPC-I1): the FIRST browser prompt Acira refused in a task (a passkey, the print dialog, a payment sheet, a certificate) is a line of the thread too: the core marks it `first`; the rest stay in Activity and Audit. */
const isFirstPrompt = (tpl: string, values: Record<string, unknown> | undefined): boolean => tpl.startsWith('notice.prompt_') && values?.first === true

/** SHOP3: the offer of a site's refusal is only in the bar of that site's own tab, which the person does not see from here: the line carries "Open <site>" (it only brings that tab to the front; the bar there has Hand back) */
type Line = {
  text: string
  open?: { tab: string; site: string }
  /** SHOP5: this line is a site's refusal or check (the run ended with it) */
  refusal?: boolean
  /** SHOP6: the task is over: the line is in the past and carries "Open <site>" (the task's tab, or the person's own tab on this address) */
  after?: { site: string; url: string; tab?: string }
}

/** SHOP6: the address the task tried on that site (its last navigation there, else the last page it read there, else the site itself): the page only, never a query. */
function addressOf(run: RunView, site: string): string {
  const onSite = (origin: string | undefined): boolean => {
    try {
      const h = new URL(String(origin)).hostname.replace(/^www\./, '').toLowerCase()
      return h === site || h.endsWith('.' + site)
    } catch { return false }
  }
  let nav: string | undefined
  let page: string | undefined
  for (const t of run.timeline) {
    if (t.kind !== 'step') continue
    const s = t.step
    if ((s.kind === 'tab_open' || s.kind === 'navigate') && s.dest && onSite(s.dest)) nav = s.dest + (s.destPath ?? '/')
    else if (s.origin && onSite(s.origin)) page = s.origin + (s.path ?? '/')
  }
  return nav ?? page ?? `https://${site}/`
}

/**
 * SHOP5 (REAL49: "Open walmart.com" brought the site's tab to the front and the chat was gone until the end): the button is the person's own intent to go to the site, so it opens the page the way Watch beside / Open the page does
 * (desktop/agent/panel.cjs showPage: the chat beside it in the browser's split or its side panel; selected outright when the window is too narrow, or when the person closed the panel on purpose). A tab that is not one of the
 * run's own (the shell answers no) is brought to the front as before.
 */
async function openSite(tab: string): Promise<void> {
  const out = (await openPage(tab).catch(() => null)) as { ok?: boolean } | null
  if (!out || out.ok !== true) await ipc().invoke('tabs.activate', { tabId: tab }).catch(() => undefined)
}

export function TaskStopLine({ run, hide, onContinue }: { run: RunView; /** notices whose sentence the end line of the run already says (DSNB1: the credits-out sentence, so it is not drawn twice) */ hide?: readonly string[]; /** SHOP5: the next step after the person passed a site's check by hand: the same Continue as a stopped task's (a new turn; the site is allowed again because a new task starts without the old one's refusals). Only the latest turn of a finished task. */ onContinue?: () => void }) {
  // SHOP6: the tab the person opened from this line: "Continue" keeps it (the normal way a chat uses the person's own tab: it is the page in front, or an attached tab when they looked elsewhere meanwhile)
  const [opened, setOpened] = useState<string | undefined>(undefined)
  const all = run.timeline.flatMap(t => (t.kind === 'event' && t.event.type === 'notice' && !hide?.includes(t.event.tpl) && (STOP_NOTICES.has(t.event.tpl) || isFirstPrompt(t.event.tpl, t.event.values)) ? [t.event] : []))
  // SHOP1: the line that promised the person's own Hand back for a site is spent once the refusal STOOD after that press (a later line of the same site says so): only the later one stays
  const stood = new Set(all.filter(e => e.tpl === 'notice.site_refusing' && e.values?.again === true).map(e => String(e.values?.site)))
  const found = all.filter(e => !(e.tpl === 'notice.site_refusing' && e.values?.button === true && stood.has(String(e.values?.site))))
  // the take-over bar of a refusal tab lives as long as the task: once the task is over the button is no longer there, and the line no longer promises it
  const over = run.endedAt !== undefined
  const tabs = useApp(s => s.tabs)
  // text and control match: the line names the bar and the button only while that tab (and so its bar) is still there
  const lineOf = (e: (typeof found)[number]): Line => {
    if (e.tpl !== 'notice.site_refusing') return { text: noticeText(e) }
    const refusal = e.values?.why !== 'hop_denied' // a site the person themselves said no to has nothing to continue
    // SHOP6: the task is over: the line is in the past, says what the person can do, and carries "Open <site>" (and Continue on the last one)
    if (over && refusal) {
      const site = String(e.values?.site ?? '')
      const tab = typeof e.values?.tab === 'string' ? e.values.tab : undefined
      return { text: tr(e.values?.why === 'check' ? "pn.run.TaskStopLine.refusedCheckEnded" : "pn.run.TaskStopLine.refusedEnded", { site }), refusal, after: { site, url: addressOf(run, site), ...(tab ? { tab } : {}) } }
    }
    if (e.values?.button !== true) return { text: noticeText(e), refusal }
    const plain = (): Line => ({ text: noticeText({ ...e, values: { ...e.values, button: false } }), refusal })
    if (over) return plain()
    const tab = typeof e.values?.tab === 'string' ? e.values.tab : undefined
    if (!tab) return { text: noticeText(e), refusal } // an older line that carries no tab: the sentence only
    if (!tabs.some(t => t.tabId === tab)) return plain() // that tab (and its bar) is gone
    return { text: noticeText(e), open: { tab, site: String(e.values?.site ?? '') }, refusal }
  }
  // ENT3: a step the organisation's own rules blocked (a site it forbids, a kind of action it forbids, a limit it set) says so in plain words, once. Never the rule's content: the thread never names the policy.
  const byOrganisation = run.timeline.some(t => t.kind === 'step' && t.step.verdict === 'block' && (t.step.ruleIds ?? []).some(id => id.startsWith('managed.')))
  if (found.length === 0 && !byOrganisation) return null
  // one line per site: the same hand-over twice reads as one
  const all2: Line[] = [...found.map(lineOf), ...(byOrganisation ? [{ text: tr('ent.blocked.line') }] : [])]
  const lines = all2.filter((l, i) => all2.findIndex(x => x.text === l.text) === i)
  // SHOP5: one next step for the person who did a site's check by hand after the task ended: Continue, once, on the last such line (never on a stopped task: its end line has Resume)
  const continueAt = onContinue && run.state === 'done' ? lines.map(l => l.refusal === true).lastIndexOf(true) : -1
  // SHOP6: "Open <site>" after the end: the task's tab or the person's own new tab, the chat beside it; if the shell cannot, the address opens as any link of the chat does
  const openAfter = async (a: NonNullable<Line['after']>): Promise<void> => {
    const out = await openSiteTab({ site: a.site, url: a.url, ...(a.tab ? { tabId: a.tab } : {}) }).catch(() => null)
    if (out?.ok === true) { setOpened(out.tabId); return }
    void ipc().invoke('open-link', { url: a.url, foreground: true }).catch(() => undefined)
  }
  // SHOP6: Continue keeps that tab: when the page the person opened is still there but no longer the one in front, it is attached the normal way (the composer's own tab chip, read-only like any attached tab)
  const doContinue = (): void => {
    if (opened) {
      const s = appStore.get()
      if (s.tabs.some(t => t.tabId === opened) && activeTab(s)?.tabId !== opened) patchPrefs(run.chatId, p => (p.attachments.some(a => a.tabId === opened) ? {} : { attachments: [...p.attachments, { tabId: opened, allowActions: false }] }))
    }
    onContinue?.()
  }
  return (
    <div className="ap-injection" data-testid="task-stop-line">
      {lines.map(({ text, open, after }, i) => (
        <p key={text} className="ap-acira-line">
          <ShieldCheck size={16} className="ap-acira-line__icon" />
          <span>
            {text}
            {open && <>{' '}<button type="button" className="ap-link-btn acira-link" data-testid="open-refused-tab" onClick={() => { void openSite(open.tab) }}>{tr("pn.run.WorkLog.openRefusedSite", { site: open.site })}</button></>}
            {after && (
              <span className="ap-acira-line__actions">
                <button type="button" className="ap-link-btn acira-link" data-testid="open-refused-tab" onClick={() => { void openAfter(after) }}>{tr("pn.run.WorkLog.openRefusedSite", { site: after.site })}</button>
                {i === continueAt && <button type="button" className="ap-link-btn acira-link" data-testid="continue-after-check" onClick={doContinue}>{tr("setup.continue")}</button>}
              </span>
            )}
          </span>
        </p>
      ))}
    </div>
  )
}
