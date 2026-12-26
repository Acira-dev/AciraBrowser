// SPDX-License-Identifier: AGPL-3.0-only
// Where Acira Cloud lives. Config is read from the environment / an app config file; when it is absent the app is
// "offline" (Free, bring-your-own key / local models) and nothing here ever throws.
import type { CaptchaConfig, CloudConfig, CloudFileConfig, EnvLike, LegalLinks } from './types'

const trim = (v: string | undefined): string => (typeof v === 'string' ? v.trim() : '')

function cleanUrl(v: string): string | null {
  try {
    const u = new URL(v)
    if (u.protocol !== 'https:' && !isLoopbackHost(u.hostname)) return null // never talk to a remote project over plain http
    return u.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1' || hostname.endsWith('.localhost')
}

/**
 * ACIRA_CLOUD_URL + ACIRA_CLOUD_ANON_KEY (+ optional ACIRA_CLOUD_FUNCTIONS_URL). `file` is a packaged/app config
 * ({ url, anonKey, functionsUrl }) used for any value the environment does not set. Returns null when either required value is missing.
 */
export function loadCloudConfig(env: EnvLike, file?: CloudFileConfig | null): CloudConfig | null {
  const url = cleanUrl(trim(env.ACIRA_CLOUD_URL) || trim(file?.url))
  const anonKey = trim(env.ACIRA_CLOUD_ANON_KEY) || trim(file?.anonKey)
  if (!url || !anonKey) return null
  const functions = cleanUrl(trim(env.ACIRA_CLOUD_FUNCTIONS_URL) || trim(file?.functionsUrl)) ?? `${url}/functions/v1`
  const captcha = loadCaptchaConfig(env, file)
  return { supabaseUrl: url, anonKey, functionsUrl: functions, legal: loadLegalLinks(env, file), ...(captcha ? { captcha } : {}) }
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

/** Page links must be https (or a local test address); anything else is dropped, never shown or opened. */
function pageUrl(v: string | undefined): string | undefined {
  const s = trim(v)
  if (!s) return undefined
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

/** Legal pages and support contacts: environment first (ACIRA_LEGAL_TERMS_URL ...), then the app config file (legalTermsUrl ...). */
export function loadLegalLinks(env: EnvLike, file?: CloudFileConfig | null): LegalLinks {
  const out: LegalLinks = {}
  const termsUrl = pageUrl(trim(env.ACIRA_LEGAL_TERMS_URL) || trim(file?.legalTermsUrl))
  const privacyUrl = pageUrl(trim(env.ACIRA_LEGAL_PRIVACY_URL) || trim(file?.legalPrivacyUrl))
  const refundUrl = pageUrl(trim(env.ACIRA_LEGAL_REFUND_URL) || trim(file?.legalRefundUrl))
  const supportUrl = pageUrl(trim(env.ACIRA_SUPPORT_URL) || trim(file?.supportUrl))
  const email = trim(env.ACIRA_SUPPORT_EMAIL) || trim(file?.supportEmail)
  if (termsUrl) out.termsUrl = termsUrl
  if (privacyUrl) out.privacyUrl = privacyUrl
  if (refundUrl) out.refundUrl = refundUrl
  if (supportUrl) out.supportUrl = supportUrl
  if (EMAIL.test(email)) out.supportEmail = email
  return out
}

/**
 * ACIRA_CAPTCHA_PROVIDER / ACIRA_CAPTCHA_SITE_KEY / ACIRA_CAPTCHA_PAGE_URL, or captchaProvider / captchaSiteKey / captchaPageUrl in the app config.
 * All three must be valid, otherwise there is no CAPTCHA (a half configuration must never lock people out of sign-in on the client side).
 */
export function loadCaptchaConfig(env: EnvLike, file?: CloudFileConfig | null): CaptchaConfig | undefined {
  const provider = (trim(env.ACIRA_CAPTCHA_PROVIDER) || trim(file?.captchaProvider)).toLowerCase()
  const siteKey = trim(env.ACIRA_CAPTCHA_SITE_KEY) || trim(file?.captchaSiteKey)
  const page = pageUrl(trim(env.ACIRA_CAPTCHA_PAGE_URL) || trim(file?.captchaPageUrl))
  if ((provider !== 'turnstile' && provider !== 'hcaptcha') || !/^[0-9A-Za-z_-]{6,80}$/.test(siteKey) || !page) return undefined
  return { provider, siteKey, pageUrl: page }
}

/** The project the browser's usage metrics use. The cloud client refuses to be pointed at it (founder safety rule). */
export const FORBIDDEN_PROJECT_HOSTS: readonly string[] = ['kqioquxkyprnaupqocnx.supabase.co']

export function assertNotBrowserMetricsProject(config: CloudConfig): void {
  const host = new URL(config.supabaseUrl).hostname
  if (FORBIDDEN_PROJECT_HOSTS.includes(host)) throw new Error('Acira Cloud must not use the browser metrics project.')
}
