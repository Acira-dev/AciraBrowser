// SPDX-License-Identifier: AGPL-3.0-only
// Two accounts inside ONE browser profile (21 section 2.6): a shared cookie jar cannot isolate them, so Acira does
// not pretend to. It reads which account the PAGE is acting as (AX "Google Account: Name (email)", "Signed in as
// <email>", the `authuser` parameter / `/u/N/` path), compares that with the account the user's own messages name,
// and reports `wrong_account` so the fact-rule floor F5 Blocks writes. In-site account switches are class
// `account_switch` (a human decision, floor); this module only offers the matcher for them.
// The page controls what it displays, so this is a safety net against honest mistakes, not a defence against a
// page that fakes its account banner (that page is the same page the injection defences already treat as data).

import { createHash } from 'node:crypto'
import { SAME_PROFILE_MULTI_ACCOUNT_CHIP } from './templates'

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g

const ACTING_PATTERNS: RegExp[] = [
  // Google's account button: aria-label "Google Account: Jane Doe  (jane@gmail.com)"
  /Google Account:[\s\S]{0,160}?\(\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*\)/i,
  /(?:signed|logged)\s+in\s+as\s*:?\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i,
  /(?:current\s+)?account\s*:\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i,
]

export interface ActingAccount {
  email?: string
  /** Index from `?authuser=N` or `/u/N/`. */
  authuser?: number
  source: 'ax' | 'url' | 'none'
}

export function extractEmails(text: string | undefined | null): string[] {
  if (!text) return []
  const out = new Set<string>()
  for (const m of String(text).matchAll(EMAIL_RE)) out.add(m[0].toLowerCase())
  return [...out]
}

export function authuserOf(url: string | undefined | null): number | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    const q = u.searchParams.get('authuser')
    if (q !== null && /^\d{1,2}$/.test(q)) return Number(q)
    const m = /\/u\/(\d{1,2})(?:\/|$)/.exec(u.pathname)
    if (m) return Number(m[1])
  } catch {
    /* not a URL */
  }
  return undefined
}

export function extractActingAccount(input: { axText?: string; url?: string }): ActingAccount {
  const authuser = authuserOf(input.url)
  const text = input.axText ?? ''
  for (const re of ACTING_PATTERNS) {
    const m = re.exec(text)
    if (m) return { email: m[1].toLowerCase(), ...(authuser !== undefined ? { authuser } : {}), source: 'ax' }
  }
  return authuser !== undefined ? { authuser, source: 'url' } : { source: 'none' }
}

/** Emails the USER typed in their own messages (any role: sender, recipient, account). See `namedAccountEmails` for the ones that NAME an account. */
export function taskNamedEmails(userMessages: readonly string[]): string[] {
  const out = new Set<string>()
  for (const msg of userMessages) for (const e of extractEmails(msg)) out.add(e)
  return [...out]
}

// ---- PRO-2: which account did the person name, and which one is the page acting as? -----------------------------------------------

const SEND_VERB = /\b(send|sending|sent|e-?mail|forward|reply|respond|compose|write|draft|schedule|reschedule|book|create|post|publish|submit|file|order|buy|pay|invite|share|archive|delete)\b/i
/** "the email from bob@x.com": bob SENT it, he is not the account the person works in. */
const SOURCE_NOUN_BEFORE_FROM = /\b(?:e-?mails?|mails?|messages?|msgs?|threads?|invites?|newsletters?|notifications?)\s+(?:[\w'-]+\s+){0,2}from$/i

/** Does the text just before / after an address say "THIS is the account" (as opposed to a recipient, a sender, a contact)? */
// FIX-4: the verbs that SEND from an account ("send it from x"); the longer list above also has verbs that merely act on mail ("archive everything from x": x is a sender there)
const SENDING_VERB = /\b(send|sending|sent|e-?mail|forward|reply|respond|compose|write|draft)\b/i

/**
 * Does the text just before / after an address say "THIS is the account"? `strict` keeps only the cues that cannot be form data or a sender: "signed in as x", "in my work account x",
 * "x's inbox", "send ... from x". "as x", "using x", "use x", "via x", "my email is x" and the verbs that only act on mail ("archive everything from x") are left out: a form task says
 * "the email sam@x" and "sign up using sam@x" without naming an account, and a question about an account that cannot be read must never come from those.
 */
function accountCued(leftRaw: string, rightRaw: string, strict = false): boolean {
  const left = leftRaw.replace(/[("'`\s]+$/, '').toLowerCase()
  const right = rightRaw.toLowerCase()
  // "signed in as x", "log in with x", "as x", "using x", "use x", "via x"
  if (/\b(?:signed|logged)\s+in\s+(?:as|with|to)\s*:?$/.test(left)) return true
  if (/\b(?:sign|log)\s*in\s+(?:as|with|to)\s*:?$/.test(left)) return true
  if (!strict && /\b(?:as|using|use|via)\s*:?$/.test(left)) return true
  // "account x", "my work account: x", "in my inbox x", "with the personal account x"
  if (/\baccount(?:\s+(?:is|called|named))?\s*[:=,-]?$/.test(left)) return true
  if (/\b(?:with|in|on|under|from|into|through)\s+(?:my\s+|the\s+|your\s+)?(?:[a-z]+\s+){0,2}(?:account|login|profile|inbox|mailbox)\s*[:=,-]?$/.test(left)) return true
  // "the inbox for x", "calendar of x", "inbox on mail.test for x"
  if (/\b(?:account|login|profile|inbox|mailbox|calendar|drive)\s+(?:(?:on|at|in)\s+[\w.-]+\s+)?(?:for|of)\s*:?$/.test(left)) return true
  // "my email is x", "my address: x" (their own address)
  if (!strict && /\b(?:my|the)\s+(?:[a-z]+\s+){0,2}(?:e-?mail|address)\s*(?:is|:)?$/.test(left)) return true
  // "send it from x": the sending account, unless it is "the email from x" (a sender)
  if (/\bfrom$/.test(left)) {
    // "send an email from x" / "compose a message from x": x is the sending account
    if (/\b(?:send|sending|compose|write|draft)\s+(?:an?\s+|the\s+|new\s+)?(?:[\w'-]+\s+){0,2}(?:e-?mails?|mails?|messages?)\s+from$/.test(left)) return true
    if ((strict ? SENDING_VERB : SEND_VERB).test(left) && !SOURCE_NOUN_BEFORE_FROM.test(left)) return true
  }
  // "x's inbox", "x account"
  if (/^\s*(?:'s|’s)\s+(?:account|inbox|mailbox|calendar|drive|profile)\b/.test(right)) return true
  if (/^\s+(?:account|login)\b/.test(right)) return true
  return false
}

/**
 * The addresses the person's own messages NAME AS THE ACCOUNT to work in ("send it from bob@x", "using bob@x", "in my bob@x account", "as bob@x").
 * A recipient ("send it to bob@x"), a sender ("the email from bob@x") or a contact is not an account: before PRO-2 every address in the
 * message counted, so "email bob@x.com that I am late" on Gmail (whose page always shows the signed-in address) looked like the wrong account.
 */
export function namedAccountEmails(userMessages: readonly string[], strict = false): string[] {
  const out = new Set<string>()
  for (const raw of userMessages) {
    const text = String(raw ?? '')
    for (const m of text.matchAll(EMAIL_RE)) {
      const at = m.index ?? 0
      const head = text.slice(Math.max(0, at - 90), at)
      const parts = head.split(/[!?;\n]|\.(?=\s)/)
      const left = parts[parts.length - 1] ?? ''
      if (accountCued(left, text.slice(at + m[0].length, at + m[0].length + 40), strict)) out.add(m[0].toLowerCase())
    }
  }
  return [...out]
}

// FIX-4: a request that names ONE OF SEVERAL accounts by words, with no address ("from my second account", "in my work account"). A page cannot be compared with such a phrase (which address is "work"?),
// so it is the person's question to answer once: "you asked for your second account, Acira can't tell which one this is". A plain "my account" names no account in particular and never counts.
const ACCOUNT_BY_WORDS = /\b(?:from|using|with|as|via|through|under|in|on) (?:my|the|your) (first|second|third|other|work|personal|business|secondary|alternate|alt|main|primary) (?:(?:google|gmail|microsoft|github|e-?mail|mail) )?(account|profile|login|identity|mailbox|inbox)\b/i

/** The words that name an account without an address in the person's own messages ("my second account"), or undefined. Short, lower-case, from the person's own text. */
export function namedAccountPhrase(userMessages: readonly string[]): string | undefined {
  for (const raw of userMessages) {
    const m = ACCOUNT_BY_WORDS.exec(String(raw ?? ''))
    if (m) return `${m[1]!.toLowerCase()} ${m[2]!.toLowerCase()}`
  }
  return undefined
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * ALIAS naming: the person calls an account they have signed in by its local part or its display name ("my randomdude account", "in Jane's
 * inbox"). Only accounts already KNOWN (declared on a profile or seen signed in) can be named this way, only with an account noun in the same
 * sentence, and never as part of an address.
 */
export function namedKnownAccounts(userMessages: readonly string[], known: ReadonlyArray<{ email: string; name?: string }>): string[] {
  const sentences = userMessages.flatMap(m => String(m ?? '').split(/[!?;\n]|\.(?=\s)/))
  const out = new Set<string>()
  for (const k of known) {
    const email = k.email.trim().toLowerCase()
    const local = email.split('@')[0] ?? ''
    const names = [local.length >= 4 ? local : '', k.name && k.name.trim().length >= 3 ? k.name.trim().toLowerCase() : ''].filter(Boolean)
    for (const n of names) {
      const re = new RegExp(`(?<![a-z0-9@._-])${escapeRe(n)}(?:'s|\\u2019s)?(?![a-z0-9@_-])`, 'i')
      if (sentences.some(s => re.test(s) && /\b(account|inbox|mailbox|login|profile)\b/i.test(s))) out.add(email)
    }
  }
  return [...out]
}

export interface DetectedAccount {
  email?: string
  /** The display name the page showed ("Jane Doe"). Page text: used for a label and for alias matching only. */
  name?: string
  /** An account that is not an e-mail address (GitHub). */
  handle?: string
  service?: 'google' | 'microsoft' | 'github'
  authuser?: number
  source: 'ax' | 'title' | 'url' | 'none'
}

const GOOGLE_LABEL = /Google Account:\s*([^(]{1,80}?)\s*\(\s*([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*\)/i
const MS_MANAGER = /Account manager for\s+([^\n,("]{1,60})/i
const MS_MANAGER_EMAIL = /Account manager for[^\n]{0,100}?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i
const GITHUB_SIGNED_IN = /Signed in as\s+@?([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)(?![A-Za-z0-9@.-])/i
/** Gmail's tab title: "Inbox (3) - jane@gmail.com - Gmail" (Workspace: "... - Acme Mail"). Known e-mail app titles only. */
const GMAIL_TITLE = /(?:^|\s-\s)([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\s-\s(?:Gmail|[^-]{1,40}\bMail)\s*$/i

const cleanLabel = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)

/**
 * What the page says about the account it is acting as, from signals that are cheap and robust (no new request, no click):
 *  - Google: the account button label "Google Account: Name (email)", Gmail's tab title, `?authuser=N` / `/u/N/`;
 *  - Microsoft: "Account manager for Name (email)" (the name when the address is not on the page);
 *  - GitHub: "Signed in as handle" (only on github.com, only while the menu shows it);
 *  - anything else that says "signed in as <email>" / "Account: <email>".
 * Nothing recognisable -> `{ source: 'none' }`: the account is UNKNOWN and nothing is compared (never guessed).
 */
export function detectActingAccount(input: { axText?: string; url?: string; title?: string }): DetectedAccount {
  const base = extractActingAccount(input)
  const text = input.axText ?? ''
  const out: DetectedAccount = { ...base }
  const g = GOOGLE_LABEL.exec(text)
  if (g) {
    out.service = 'google'
    const name = cleanLabel(g[1] ?? '')
    if (name) out.name = name
    if (!out.email) {
      out.email = g[2]!.toLowerCase()
      out.source = 'ax'
    }
  }
  if (!out.email && input.title) {
    const t = GMAIL_TITLE.exec(input.title)
    if (t) {
      out.email = t[1]!.toLowerCase()
      out.service = 'google'
      out.source = 'title'
    }
  }
  if (!out.email) {
    const m = MS_MANAGER.exec(text)
    if (m) {
      out.service = 'microsoft'
      const name = cleanLabel(m[1] ?? '')
      if (name) out.name = name
      const e = MS_MANAGER_EMAIL.exec(text)
      if (e) out.email = e[1]!.toLowerCase()
      out.source = 'ax'
    }
  }
  if (!out.email && !out.name) {
    let host = ''
    try {
      host = input.url ? new URL(input.url).hostname.toLowerCase() : ''
    } catch {
      host = ''
    }
    if (host === 'github.com' || host.endsWith('.github.com')) {
      const h = GITHUB_SIGNED_IN.exec(text)
      if (h) {
        out.handle = h[1]!.toLowerCase()
        out.service = 'github'
        out.source = 'ax'
      }
    }
  }
  return out
}

/** One stable identity string for an account the page showed: the address, else `github:handle`, else the display name. Undefined = unknown. */
export function accountIdentity(a: Pick<DetectedAccount, 'email' | 'handle' | 'service' | 'name'>): string | undefined {
  if (a.email) return a.email.toLowerCase()
  if (a.handle) return `${a.service ?? 'handle'}:${a.handle.toLowerCase()}`
  if (a.name) return `name:${a.name.toLowerCase()}`
  return undefined
}

export function hashAccount(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 16)
}

export interface AccountFacts {
  acting_account_email?: string
  /** DFacts.acting_account_hash (the email itself never goes into quarantine facts). */
  acting_account_hash?: string
  acting_account_index?: number
  acting_known: boolean
  task_named_emails: string[]
  /** Task names an email and the page acts as a different one. Fact-rule F5 Blocks writes on this. */
  wrong_account: boolean
}

export function accountFacts(input: { axText?: string; url?: string; userMessages: readonly string[] }): AccountFacts {
  const acting = extractActingAccount({ axText: input.axText, url: input.url })
  // PRO-2: only addresses the person NAMED AS THE ACCOUNT count (not a recipient or a sender)
  const named = namedAccountEmails(input.userMessages)
  const wrong = named.length > 0 && !!acting.email && !named.includes(acting.email)
  return {
    ...(acting.email ? { acting_account_email: acting.email, acting_account_hash: hashAccount(acting.email) } : {}),
    ...(acting.authuser !== undefined ? { acting_account_index: acting.authuser } : {}),
    acting_known: !!acting.email,
    task_named_emails: named,
    wrong_account: wrong,
  }
}

const SWITCH_RE = /\b(switch|change|choose|use another|add another|add account|manage)\b[^.]{0,20}\b(account|user|profile)s?\b|\bsign(?:\s|-)?out of (?:all|this) account|\bsign out\b|\blog ?out\b/i

/** Button/link names that switch the signed-in account inside a site (class `account_switch`: a human decides). */
export function looksLikeAccountSwitch(name: string | undefined | null): boolean {
  return !!name && SWITCH_RE.test(name)
}

/** Remembers which accounts a (profile, origin) acted as, to notice a switch mid-run and to drive the Settings chip. */
export class MultiAccountTracker {
  private seen = new Map<string, string[]>()

  observe(profileId: string, origin: string, email: string | undefined): { switched: boolean; previous?: string } {
    if (!email) return { switched: false }
    const key = `${profileId}|${origin}`
    const list = this.seen.get(key) ?? []
    const last = list[list.length - 1]
    if (last !== email) list.push(email)
    this.seen.set(key, list)
    return last && last !== email ? { switched: true, previous: last } : { switched: false }
  }

  accountsSeen(profileId: string, origin?: string): string[] {
    const out = new Set<string>()
    for (const [k, v] of this.seen) {
      const [p, o] = k.split('|')
      if (p === profileId && (!origin || o === origin)) for (const e of v) out.add(e)
    }
    return [...out]
  }

  /** True when one profile shows two or more accounts on the same origin (the cookie jar cannot keep them apart). */
  hasMultipleAccounts(profileId: string, origin: string): boolean {
    return this.accountsSeen(profileId, origin).length >= 2
  }

  /** Every (profile, origin) that showed two or more accounts, with the emails seen. */
  multi(): Array<{ profileId: string; origin: string; accounts: string[] }> {
    const out: Array<{ profileId: string; origin: string; accounts: string[] }> = []
    for (const [k, v] of this.seen) {
      const [profileId, origin] = k.split('|')
      const accounts = [...new Set(v)]
      if (accounts.length >= 2) out.push({ profileId: profileId!, origin: origin!, accounts })
    }
    return out
  }

  /** Text for the Settings chip, or undefined when there is nothing to warn about. */
  chipFor(profileId: string, origin: string): string | undefined {
    return this.hasMultipleAccounts(profileId, origin) ? SAME_PROFILE_MULTI_ACCOUNT_CHIP : undefined
  }
}
