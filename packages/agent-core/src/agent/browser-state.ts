// SPDX-License-Identifier: AGPL-3.0-only
// EXEC4 slice D: the per-step browser-state note: the local time with its zone, the run's tabs, a dialog that is waiting, and "tab N changed since you last saw it".
//
// Ported for Acira from nanobrowser src/agent/header.ts (Apache-2.0, https://github.com/nanobrowser/nanobrowser): `time()`, `tabLine()`, `browserState()` (the block, one line per fact, a
// changed-tab line that says earlier refs may be stale). Adapted: every page-derived string (a tab TITLE) is untrusted page text and is wrapped in its own random-tag UNTRUSTED envelope
// (agent/prefetch.ts wrapUntrusted), cut to 60 characters and passed through the host's scrubber by the caller; a tab is named by its site, not its full address (no path, no query);
// no permission mode line (ours is decided by the engine, not by the model). Pure: nothing here reads a page, allows or runs anything.

import { wrapUntrusted } from './prefetch'

export interface BrowserStateTab {
  id: string
  title: string
  url: string
  active?: boolean
}

export interface BrowserStateInput {
  now: Date
  /** IANA zone of the person's computer; the runtime's own when absent */
  timeZone?: string
  tabs: ReadonlyArray<BrowserStateTab>
  /** tabs where a JavaScript dialog is waiting for handle_dialog */
  pendingDialogTabs?: ReadonlyArray<string>
  /** tabs whose address changed since the model last saw them, with the site they are on now */
  changed?: ReadonlyArray<{ id: string; url: string }>
  /** the host's scrubber of registered secrets and masked values, applied to every page-derived string */
  scrub?: (text: string) => string
}

const TITLE_MAX = 60

function timeLine(now: Date, timeZone?: string): string {
  let zone = timeZone
  try {
    zone = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now)
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} (${zone})`
  } catch {
    return `${now.toISOString().slice(0, 16).replace('T', ' ')} (UTC)`
  }
}

const siteOf = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, '') || 'this site'
  } catch {
    return 'this site'
  }
}

/** The note as text, or undefined when there is nothing to say (no tabs and no time is never the case: the time is always given). */
export function renderBrowserState(i: BrowserStateInput): string {
  const scrub = i.scrub ?? ((t: string): string => t)
  const lines = [`time: ${timeLine(i.now, i.timeZone)}`]
  const title = (t: BrowserStateTab): string => wrapUntrusted(scrub((t.title || '(untitled)').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)).replace(/<\/?\s*browser-state\b[^>]*>/gi, '[neutralized]'), siteOf(t.url), TITLE_MAX)
  const active = i.tabs.find((t) => t.active)
  const others = i.tabs.filter((t) => t !== active)
  lines.push(active ? `active tab: [${active.id}] ${siteOf(active.url)} ${title(active)}` : 'active tab: none')
  if (others.length) lines.push(`other tabs: ${others.slice(0, 8).map((t) => `[${t.id}] ${siteOf(t.url)} ${title(t)}`).join(' · ')}${others.length > 8 ? ` · ${others.length - 8} more` : ''}`)
  for (const id of i.pendingDialogTabs ?? []) lines.push(`pending: a JavaScript dialog is waiting on tab ${id}; answer it with handle_dialog`)
  for (const c of i.changed ?? []) lines.push(`tab ${c.id} changed since you last saw it (now on ${siteOf(c.url)}); earlier refs may be stale, look at it again`)
  return ['<browser-state>', ...lines, '</browser-state>'].join('\n')
}
