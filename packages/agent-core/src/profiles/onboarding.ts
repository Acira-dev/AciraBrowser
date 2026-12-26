// SPDX-License-Identifier: AGPL-3.0-only
// Account onboarding helpers (pure). The user names an account ("use my work gmail randomdude@gmail.com") that no
// browser profile holds: the consent flow offers to add it as a profile (a card the model cannot answer), opens that
// account's sign-in page for the USER to complete (Acira never types or sees the password; 2FA, CAPTCHA and passkeys are
// human), and only then raises the usual grant card. These helpers decide WHEN to offer and WHERE to send the user.

import { parse } from 'tldts'
import { sanitizeName } from './accounts'
import { extractEmails, taskNamedEmails } from './multi-account'
import { normalizeSite } from './sites'

const EMAIL_FULL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

export function isValidEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 120 && EMAIL_FULL.test(email.trim())
}

/**
 * The email an add-account offer is about, or undefined when no offer may be made. An offer needs ALL of:
 * the model's account hint contains an email, the user's own messages contain the same email (page text and model output
 * never create an offer), and no listable profile already carries it.
 */
export function offerableEmail(hint: string, userMessages: readonly string[], knownProfileEmails: readonly (string | undefined)[]): string | undefined {
  const named = taskNamedEmails(userMessages)
  const known = new Set(knownProfileEmails.filter((e): e is string => !!e).map(e => e.trim().toLowerCase()))
  for (const e of extractEmails(hint)) {
    if (named.includes(e) && !known.has(e) && isValidEmail(e)) return e
  }
  return undefined
}

/** "randomdude@gmail.com" -> "Randomdude"; "first.last+tag@x.io" -> "First last". Bounded and sanitised like any profile name. */
export function suggestProfileName(email: string): string {
  const local = email.split('@')[0] ?? ''
  const base = local.split('+')[0]!.replace(/[._-]+/g, ' ').trim()
  const cap = base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Account'
  return sanitizeName(cap, 'Account')
}

const PROVIDER_SIGN_IN: Array<{ domains: string[]; url: string }> = [
  { domains: ['gmail.com', 'googlemail.com'], url: 'https://accounts.google.com/' },
  { domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'], url: 'https://login.live.com/' },
  { domains: ['yahoo.com', 'ymail.com'], url: 'https://login.yahoo.com/' },
  { domains: ['icloud.com', 'me.com', 'mac.com'], url: 'https://www.icloud.com/' },
  { domains: ['proton.me', 'protonmail.com'], url: 'https://account.proton.me/login' },
]

/**
 * Where the user signs in. A well-known mail provider has a fixed sign-in page; otherwise the first https site the model
 * named that belongs to the email's OWN domain (so a model can never steer the user to a look-alike login page);
 * otherwise the email's own domain. The email itself is never put in the URL.
 */
export function signInUrlFor(email: string, requestedSites: readonly string[] = []): string {
  const domain = (email.split('@')[1] ?? '').toLowerCase()
  const known = PROVIDER_SIGN_IN.find(p => p.domains.includes(domain))
  if (known) return known.url
  const reg = parse(domain, { allowPrivateDomains: true })
  for (const s of requestedSites) {
    const n = normalizeSite(s)
    if (!n || !n.startsWith('https://') || n.includes('*')) continue
    if (reg.domain && parse(new URL(n).hostname, { allowPrivateDomains: true }).domain === reg.domain) return n + '/'
  }
  return `https://${reg.domain ?? domain}/`
}
