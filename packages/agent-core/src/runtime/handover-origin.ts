// SPDX-License-Identifier: AGPL-3.0-only
// P1 (hand-over origin line): when a sign-in or a step is handed to the person, Acira says in its OWN words which site the page is really on
// (the registrable domain of the tab, read by the engine from the tab, never from the model or the page) and warns when that is not a site of
// the task or looks like a different site than the one the person named. Code, never the model. Nothing here allows, blocks or asks anything.

import { domainToUnicode } from 'node:url'
import { parse as parseDomain } from 'tldts'
import { extractUserEntities, siteInUserRequest } from '../policy/provenance'
import { say, type Say } from '../say'
import { etldPlusOne } from './util'

export interface HandoverOrigin {
  /** The registrable domain the tab is on. */
  site: string
  /** The engine's sentences about it (one). */
  says: Say[]
}

/** Characters that read like another letter, folded to one; "rn" and "vv" read like "m" and "w". */
const FOLD: Record<string, string> = {
  '0': 'o', '1': 'l', '3': 'e', '5': 's', '$': 's', i: 'l', 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'l', 'ј': 'j', 'ѕ': 's', 'ӏ': 'l', 'ο': 'o', 'α': 'a', 'ρ': 'p', 'ν': 'v', 'ı': 'l',
}

export function skeleton(label: string): string {
  const base = label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/rn/g, 'm').replace(/vv/g, 'w')
  return [...base].map((c) => FOLD[c] ?? c).join('').replace(/[-_]/g, '')
}

function labelOf(domain: string): string {
  let shown = domain
  try {
    shown = domainToUnicode(domain) || domain
  } catch {
    /* keep the address as it is */
  }
  const parsed = parseDomain(shown)
  return (parsed.domainWithoutSuffix ?? shown.split('.')[0] ?? '').toLowerCase()
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (Math.abs(a.length - b.length) > 2) return 3
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return row[b.length]!
}

/** Does `site` look like `named` without being it: the same name on another suffix, a one-character or look-alike-letter change, or the named brand inside a longer name ("paypal-login.com"). */
export function looksLikeSite(site: string, named: string): boolean {
  if (!site || !named || site === named) return false
  const a = skeleton(labelOf(site))
  const b = skeleton(labelOf(named))
  if (a.length < 3 || b.length < 3) return false
  if (a === b) return true
  if (b.length >= 4 && a.length >= b.length + 3 && (a.startsWith(b) || a.endsWith(b) || a.includes(b))) return true
  return Math.min(a.length, b.length) >= 6 && editDistance(a, b) <= 1
}

/**
 * The line for a hand-over. `tabUrl` is the tab's own address (from the browser); `messages` are the person's messages; `taskOrigins` are the
 * sites of the task (the plan the person reviewed, the tab they started on). Undefined for a page that is not a web address (nothing to name).
 */
export function handoverOrigin(input: { tabUrl: string | undefined; messages: readonly string[]; taskOrigins: readonly string[] }): HandoverOrigin | undefined {
  let url: URL
  try {
    url = new URL(input.tabUrl ?? '')
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const site = etldPlusOne(url.origin)
  if (!site) return undefined
  const taskDomains = [...new Set(input.taskOrigins.map((o) => etldPlusOne(o)).filter(Boolean))]
  const named = [...new Set([...[...extractUserEntities(input.messages).hosts].map((h) => etldPlusOne(`https://${h}`)).filter(Boolean), ...taskDomains])]
  const inTask = taskDomains.includes(site) || siteInUserRequest(url.origin, input.messages, input.taskOrigins)
  if (inTask) return { site, says: [say('say.handover.on_site', { site })] }
  const twin = named.find((n) => looksLikeSite(site, n))
  if (twin) return { site, says: [say('say.handover.lookalike', { site, named: twin })] }
  if (named.length > 0 || /(^|\.)xn--/.test(url.hostname)) return { site, says: [say('say.handover.not_in_task', { site })] }
  return { site, says: [say('say.handover.on_site', { site })] }
}
