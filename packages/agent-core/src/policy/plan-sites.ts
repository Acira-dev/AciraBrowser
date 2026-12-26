// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD11 (B): the sites a task needs that the plan card does not list.
// Real run (25 Nov, office-currency-convert / office-vat-check): "convert 250 USD to EUR with the ECB rate" is a READING task, so the engine shows no plan card and `propose_task_rules` threw the
// model's sites away; opening ecb.europa.eu then asked `scope.sensitive_not_in_plan` mid-run. Now the model's proposal AT THE START of the run is vetted here and shown to the person ONCE
// ("Acira also needs these sites: ..."): what they allow joins the plan of this task (run.planOrigins), what they refuse is remembered for the task.
// Nothing here is a list of friendly sites: it only REFUSES shapes (not https, an address with credentials / a port, a raw IP, a private or local name, a user-content platform, a URL shortener, a
// look-alike label) and caps the number. The person decides on what is left; a managed policy and every other rule still apply to the site afterwards.
import { getDomain } from 'tldts'
import { isUserContentHost } from './site-identity'
import { sensitiveCategoryOfUrl, type SensitiveCategory } from './sensitive-sites'

/** At most this many sites are offered in one question; the rest are dropped (the step itself is still judged by the rules). */
export const MAX_PLAN_SITES = 6

/** Link shorteners hide where a link goes: never offered. */
const SHORTENERS: ReadonlySet<string> = new Set([
  'bit.ly', 't.co', 'tinyurl.com', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly', 'shorturl.at', 'lnkd.in', 't.ly', 'rb.gy', 'tiny.cc', 'v.gd', 'bl.ink', 'short.io', 'snip.ly', 'urlzs.com', 'qr.ae',
])

/** R101 CARD16: a link shortener host (a shown link to one is not "the page the person saw": it hides where it goes). */
export function isShortenerHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, '')
  return SHORTENERS.has(h) || SHORTENERS.has(registrable(h))
}

export type PlanSiteCategory = 'government' | 'finance' | 'health'
export interface PlanSite {
  origin: string
  host: string
  /** In plain words, when the site is sensitive (the panel shows it next to the name). */
  category?: PlanSiteCategory
}

const CATEGORY_WORD: Partial<Record<SensitiveCategory, PlanSiteCategory>> = { government: 'government', banking: 'finance', payments: 'finance', crypto: 'finance', health: 'health' }

function registrable(host: string): string {
  const parts = host.split('.')
  return parts.length <= 2 ? host : parts.slice(-2).join('.')
}

/** The sites of a model proposal that may be offered to the person (https origins only), at most MAX_PLAN_SITES, none already known. */
export function vetPlanSites(raw: readonly string[], known: (origin: string) => boolean): PlanSite[] {
  const out: PlanSite[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (out.length >= MAX_PLAN_SITES) break
    const text = String(entry ?? '').trim()
    if (!text || text.length > 200 || /[*\s]/.test(text)) continue
    let u: URL
    try {
      u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)
    } catch {
      continue
    }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) continue
    const host = u.hostname.toLowerCase().replace(/\.$/, '')
    if (!host.includes('.') || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^[\d.]+$/.test(host)) continue
    if (host === 'localhost' || /\.(?:local|localhost|internal|lan|home|corp|intranet)$/.test(host)) continue
    if (host.split('.').some((l) => l.startsWith('xn--') || l.length === 0 || l.length > 63)) continue
    try {
      if (isUserContentHost(host)) continue
    } catch {
      continue
    }
    // a shared publishing platform (the public-suffix list's private section: github.io, pages.dev, blogspot.com ...): anyone can put a page there
    const shared = getDomain(host)
    const sharedPrivate = getDomain(host, { allowPrivateDomains: true })
    if (shared && sharedPrivate && shared !== sharedPrivate) continue
    if (SHORTENERS.has(host) || SHORTENERS.has(registrable(host))) continue
    const origin = `https://${host}`
    if (seen.has(origin) || known(origin)) continue
    seen.add(origin)
    const hit = sensitiveCategoryOfUrl(origin)
    const category = hit ? CATEGORY_WORD[hit.category] : undefined
    out.push({ origin, host, ...(category ? { category } : {}) })
  }
  return out
}

/**
 * ASK7: the same site with and without the one label "www." (a person who names `newegg.com` also means `www.newegg.com`, and the other way round). Only https, no port, exactly that label; every other
 * subdomain, http, another port and every other host is not a twin. Undefined when the origin has no twin.
 */
export function wwwTwinOrigin(origin: string): string | undefined {
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return undefined
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  const twin = host.startsWith('www.') ? host.slice(4) : `www.${host}`
  if (!twin.includes('.') || twin.startsWith('www.www.')) return undefined
  return `https://${twin}`
}

/** ASK7: is the origin one the PERSON gave (their message, the plan they agreed, a tab they attached), or its www twin. `origins` are the run's person-given sets, never a model's or a page's list. */
export function personGaveSite(origin: string, ...origins: ReadonlyArray<{ has(o: string): boolean }>): boolean {
  const twin = wwwTwinOrigin(origin)
  return origins.some((s) => s.has(origin) || (twin !== undefined && s.has(twin)))
}
