// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: WHAT KIND of code a mail and a page are about. Only a sign-in, sign-up or e-mail verification code may be filled by the vault. A code that approves money, or that
// changes how the account is protected, always stays with the person. Deterministic wording rules over the mail and over the page's own text; when the wording is unclear the
// answer is "not a sign-in code" and the run hands over. (Sensitive sites are refused as a whole by the matcher, before any of this.)

export type KindRefusal = 'money' | 'security_change' | 'not_a_signin_code'

const MONEY =
  /\b(?:payments?|pay(?:ing)?|transfers?|transactions?|wire|payees?|beneficiar(?:y|ies)|withdraw(?:al|als)?|purchases?|checkout|invoices?|refunds?|order (?:total|confirmation)|authori[sz]e (?:this |the |a )?(?:payment|transaction|transfer)|approve (?:this |the |a )?(?:payment|transaction|transfer|purchase)|card (?:number|payment|verification)|iban|sepa|direct debit|standing order|amount (?:due|of)|(?:usd|eur|gbp)\s?\d|[$€£]\s?\d)\b/i
const MONEY_SYMBOL = /[$€£]\s?\d/

const SECURITY_CHANGE: RegExp[] = [
  /\b(?:reset|change|update|create|choose|set(?: up)?)\s+(?:your |a |the |new |my )*(?:account )?(?:password|passcode|e-?mail(?: address)?|phone(?: number)?|username|security (?:question|settings?))\b/i,
  /\bpassword\s+(?:reset|change|recovery|update)\b/i,
  /\b(?:forgot(?:ten)?|recover(?:y|ing)?)\s+(?:your |my )?(?:password|account|username)\b/i,
  /\brecovery\s+(?:code|e-?mail|phone|option|key|method|address)\b/i,
  /\b(?:turn|switch)\s+(?:on|off)\s+(?:2-?step|two[- ]step|two[- ]factor|2fa|mfa)\b/i,
  /\b(?:enable|disable|remove|add|set up|setup|manage|change|reset)\s+(?:your |a |the )?(?:2-?step|two[- ]step|two[- ]factor|2fa|mfa|authenticator|passkey|security key|backup codes?|trusted devices?)\b/i,
  /\b(?:delete|close|deactivate|terminate|cancel)\s+(?:your |my |the )?(?:account|profile|membership)\b/i,
  /\b(?:add|link|change|remove|verify)\s+(?:a |your |the |new )?(?:phone number|mobile number|mobile phone|new phone)\b/i,
  /\b(?:authori[sz]e|approve|allow)\s+(?:this |a |the |new )?(?:device|browser|session|app|application)\b/i,
  /\bnew (?:device|browser|location) (?:approval|authori[sz]ation)\b/i,
]

const SIGN_IN_POSITIVE: RegExp[] = [
  /\b(?:verification|verify|confirmation|confirm|security|one[- ]?time|login|log[- ]?in|sign[- ]?in|signin|sign[- ]?up|signup|access|authentication|auth|2fa|two[- ]step|2[- ]step|activation|registration|single[- ]use|temporary)\b[^.\n]{0,40}\b(?:code|passcode|pin|otp|token)\b/i,
  /\byour (?:single[- ]use |one[- ]?time |temporary )?(?:code|passcode|otp)\b/i,
  /\b(?:your|the)\s+(?:code|otp|passcode)\s*(?:is|:)/i,
  /\b(?:verify|confirm|activate|validate)\s+(?:your |the |my )?(?:e-?mail|email address|account|identity|sign[- ]?up|registration)\b/i,
  /\b(?:sign|log)[- ]?in\s+(?:to|code|verification|attempt|request)\b/i,
  /\bwelcome\b[^.\n]{0,60}\b(?:code|verify|confirm)\b/i,
]

/** Is this mail about a sign-in / sign-up / e-mail verification code, and nothing that moves money or changes the account's protection? */
export function classifyMailKind(subject: string, body: string): { ok: true } | { ok: false; why: KindRefusal } {
  const text = `${subject}\n${body}`.slice(0, 6000)
  if (MONEY.test(text) || MONEY_SYMBOL.test(text)) return { ok: false, why: 'money' }
  if (SECURITY_CHANGE.some((re) => re.test(text))) return { ok: false, why: 'security_change' }
  if (!SIGN_IN_POSITIVE.some((re) => re.test(text))) return { ok: false, why: 'not_a_signin_code' }
  return { ok: true }
}

const PAGE_REFUSE: RegExp[] = [
  /\b(?:payments?|checkout|transfers?|payees?|beneficiar(?:y|ies)|wire|withdraw(?:al)?|billing|invoices?)\b/i,
  /\b(?:reset|forgot(?:ten)?|recover(?:y)?|change|update)[ _-]?(?:your[ _-]?)?(?:password|e-?mail|phone|number)\b/i,
  /\bpassword[ _-]?(?:reset|change|recovery)\b/i,
  /\b(?:security|account)[ _-]?settings?\b/i,
  /\b(?:two[ _-]?step|2[ _-]?step|two[ _-]?factor|2fa|mfa)[ _-]?(?:setup|settings?|enrol(?:l)?ment|enable|disable)\b/i,
  /\b(?:delete|close|deactivate)[ _-]?(?:your[ _-]?)?account\b/i,
  /\b(?:authori[sz]e|approve)[ _-]?(?:this[ _-]?)?(?:device|session|payment|transaction)\b/i,
]

/** The page's own words (its address path, title, the code field's label): does any of it say money or a protection change? */
export function classifyPageKind(pageUrl: string, pageContext: string): { ok: true } | { ok: false; why: KindRefusal } {
  let path = ''
  try {
    path = decodeURIComponent(new URL(pageUrl).pathname)
  } catch {
    path = ''
  }
  const text = `${path}\n${String(pageContext ?? '')}`.slice(0, 2000)
  if (PAGE_REFUSE.some((re) => re.test(text))) return { ok: false, why: /payment|checkout|transfer|payee|beneficiar|wire|withdraw|billing|invoice|transaction/i.test(text) ? 'money' : 'security_change' }
  return { ok: true }
}
