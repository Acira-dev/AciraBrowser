// SPDX-License-Identifier: AGPL-3.0-only
// Sites whose pages are recorded only as PROTECTED frames (RP-2; until 17 Nov 2026 they were not recorded at all): banking, payments, brokerages, crypto
// exchanges, health and medical portals. A built-in list that works on the host NAME (a heuristic, not a promise that every such site is caught: the
// person can add more sites in Settings > Privacy & recording), plus the person's own list. Protected frames are sealed at rest and open only after the
// person verifies it's them at this PC (replay/protected.ts). Pure: no browser, no store.

// S2: ONE source for sensitive sites. The lists and heuristics live in policy/sensitive-sites.ts (the policy packs use the strict part,
// recording uses the strict part plus broader host words); this module keeps only the person's own list.
import { isSensitiveHostForRecording, sensitiveCategoryOfUrl } from '../policy/sensitive-sites'
import type { FrameProtection } from './protected'

/** True when the host name marks a banking, payment, brokerage, crypto, health, government, password-manager or account-security site. */
export function isSensitiveHost(hostname: string): boolean {
  return isSensitiveHostForRecording(hostname)
}

/** True when the URL's host is sensitive (an unparseable URL is not). */
export function isSensitiveUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return (u.protocol === 'http:' || u.protocol === 'https:') && isSensitiveHost(u.hostname)
  } catch {
    return false
  }
}

/** The person's own list: a host matches an entry that is the same host or a parent domain of it ("shop.example" covers "pay.shop.example"). Entries are hosts, not URLs. */
export function hostInList(hostname: string, list: readonly string[]): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  if (!host) return false
  return list.some((entry) => {
    const e = String(entry || '').toLowerCase().trim().replace(/^www\./, '').replace(/^\*\./, '').replace(/\.$/, '')
    return !!e && (host === e || host.endsWith('.' + e))
  })
}

/** Cleans what the person typed into the exclusion list: a host name from a host, a URL or "*.host", lower case, at most 200 entries. */
export function normalizeExcludedSites(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,;]+/) : []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    let text = item.trim().toLowerCase()
    if (!text) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(text)) {
      try {
        text = new URL(text).hostname
      } catch {
        continue
      }
    }
    text = text.replace(/^\*\./, '').replace(/^www\./, '').replace(/[/?#:].*$/, '').replace(/\.$/, '')
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(text) && !/^[a-z0-9-]+$/.test(text)) continue
    if (text.length > 100 || out.includes(text)) continue
    out.push(text)
    if (out.length >= 200) break
  }
  return out
}

const CATEGORY_LABEL: Record<string, string> = {
  banking: 'bank site', payments: 'payment site', crypto: 'crypto site', health: 'health site', government: 'government site',
  password_manager: 'password manager', account_security: 'account security page',
}

/** Short words for the locked placeholder ("Protected: bank site"). From the category when the policy list knows the site, else from the host words. */
export function protectedLabelFor(url: string): string {
  const hit = sensitiveCategoryOfUrl(url)
  if (hit && CATEGORY_LABEL[hit.category]) return CATEGORY_LABEL[hit.category]!
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return 'sensitive site'
  }
  if (/(^|[.\-_])(mychart|myhealth|patients?|health\w*|healthcare|clinics?|hospitals?|medical|medicare|medicaid|nhs|pharmacy|labcorp|questdiagnostics|kaiser|anthem|cigna|aetna|unitedhealthcare|doctolib|zocdoc|ameli|telehealth)([.\-_]|$)/.test(host)) return 'health site'
  if (/(coinbase|binance|kraken|gemini|bitstamp|bitpanda)/.test(host)) return 'crypto site'
  if (/(schwab|fidelity|vanguard|etrade|robinhood|interactivebrokers)/.test(host)) return 'investment site'
  if (/(paypal|venmo|wise|revolut|klarna|zelle|cashapp|stripe)/.test(host)) return 'payment site'
  if (/bank|credit|chase|wellsfargo|citi|hsbc|barclays|lloyds|natwest|santander|bnp|societegenerale|creditagricole|boursorama|ing|rabobank|sparkasse|postbank|unicredit/.test(host)) return 'bank site'
  return 'sensitive site'
}

/**
 * RP-2 (17 Nov 2026): how a page is recorded. undefined = an ordinary page (recorded as usual when recording is on); otherwise the page is recorded
 * as PROTECTED frames (sealed, viewable only after the person verifies it's them at this PC): a built-in sensitive site or one on the person's list.
 */
export function recordingProtectionFor(url: string | undefined, excluded: readonly string[]): FrameProtection | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
    if (isSensitiveHost(u.hostname)) return { why: 'sensitive', label: protectedLabelFor(url) }
    if (hostInList(u.hostname, excluded)) return { why: 'your_list', label: 'site on your list' }
    return undefined
  } catch {
    return undefined
  }
}

/** True when this page may be recorded as an ordinary (not protected) frame: neither built-in sensitive nor on the person's list. */
export function recordingAllowedFor(url: string | undefined, excluded: readonly string[]): boolean {
  if (!url) return true
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return true
    return !isSensitiveHost(u.hostname) && !hostInList(u.hostname, excluded)
  } catch {
    return true
  }
}
