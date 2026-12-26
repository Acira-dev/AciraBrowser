// SPDX-License-Identifier: AGPL-3.0-only
// S2: sensitive-site safety packs. Built-in, deterministic site categories (banking / finance, health, government / ID, crypto,
// account-security pages, password managers, payments) enforced as LOCKED defaults: on such a page every consequential write
// (tier >= 2: submit, send, post, pay, transfer, delete, account change, upload, consent ...) is a locked Ask, whatever a task rule,
// "Always on this site", an amount cap, Skip confirmations or the quarantine engine would otherwise allow. Reading, scrolling, typing
// and plain clicks are unchanged (the agent can still work the page). The person can see every pack and relax the ones marked
// relaxable (health, government); money, crypto, password managers and account-security pages cannot be relaxed.
//
// Everything is local: a small built-in domain list plus heuristics (government / bank suffixes, bank-like names, account-security
// paths, transfer-shaped form destinations). No URL is ever sent anywhere to decide this.

import { getDomain } from 'tldts'
import type { ActionFacts } from '../contracts'
import { parseUrl } from './urls'

export type SensitiveCategory = 'banking' | 'health' | 'government' | 'crypto' | 'account_security' | 'password_manager' | 'payments'

export interface SensitivePackInfo {
  id: SensitiveCategory
  label: string
  /** What the pack does, in the panel's words. */
  description: string
  /** The person may turn this pack off (it then falls back to their ordinary rules). */
  relaxable: boolean
}

export const SENSITIVE_PACKS: readonly SensitivePackInfo[] = [
  { id: 'banking', label: 'Banking and finance', description: 'Always asks before submitting, sending or changing anything on bank, brokerage, business-banking and corporate-card sites.', relaxable: false },
  { id: 'payments', label: 'Payments', description: 'Always asks before anything that pays, sends money or changes payment details, including accounting, bill pay, payroll and expense tools.', relaxable: false },
  { id: 'crypto', label: 'Crypto and exchanges', description: 'Always asks before any trade, transfer, withdrawal or setting change on crypto sites.', relaxable: false },
  { id: 'password_manager', label: 'Password managers', description: 'Always asks before changing anything in a password manager.', relaxable: false },
  { id: 'account_security', label: 'Account security pages', description: 'Always asks before changing passwords, two-step verification, recovery or sign-in settings.', relaxable: false },
  { id: 'health', label: 'Health and medical', description: 'Always asks before submitting or sending anything on patient portals and health services.', relaxable: true },
  { id: 'government', label: 'Government and ID', description: 'Always asks before submitting anything on government, tax and identity services.', relaxable: true },
]

const PACK = new Map(SENSITIVE_PACKS.map((p) => [p.id, p]))
export const isRelaxable = (c: SensitiveCategory): boolean => PACK.get(c)?.relaxable === true

/** Registrable domains (or exact hosts) by category. Small on purpose: heuristics cover the long tail. */
const DOMAINS: Record<string, SensitiveCategory> = {}
const add = (c: SensitiveCategory, list: string) => {
  for (const d of list.split(/\s+/).filter(Boolean)) DOMAINS[d] = c
}
add('banking', `chase.com bankofamerica.com wellsfargo.com citi.com citibank.com capitalone.com usbank.com pnc.com tdbank.com truist.com ally.com
  schwab.com fidelity.com vanguard.com etrade.com robinhood.com americanexpress.com discover.com sofi.com chime.com
  barclays.co.uk hsbc.com hsbc.co.uk lloydsbank.com natwest.com santander.com santander.co.uk halifax.co.uk nationwide.co.uk monzo.com starlingbank.com
  revolut.com n26.com bnpparibas.net bnpparibas.com societegenerale.fr credit-agricole.fr labanquepostale.fr boursorama.com lcl.fr caisse-epargne.fr
  creditmutuel.fr ing.com ing.de deutsche-bank.de commerzbank.de sparkasse.de dkb.de comdirect.de rbc.com td.com scotiabank.com bmo.com cibc.com
  commbank.com.au westpac.com.au anz.com.au nab.com.au ubs.com credit-suisse.com intesasanpaolo.com unicredit.it bbva.es caixabank.es`)
// Q-SEC2 (board #5): business banking and corporate cards (the banks and spend platforms of the companies that use Acira)
add('banking', `mercury.com brex.com ramp.com relayfi.com novo.co bluevine.com svb.com qonto.com tide.co shine.fr`)
add('payments', `paypal.com stripe.com wise.com venmo.com cash.app squareup.com klarna.com afterpay.com affirm.com adyen.com zellepay.com
  remitly.com westernunion.com moneygram.com payoneer.com skrill.com lydia-app.com paylib.fr`)
// Q-SEC2 (board #5): back-office finance that pays, invoices or runs payroll: accounting / ERP, bill pay, payroll, expenses, global payments
add('payments', `intuit.com quickbooks.com xero.com netsuite.com bill.com getdivvy.com gusto.com adp.com paychex.com rippling.com deel.com
  expensify.com freshbooks.com waveapps.com sage.com tipalti.com airbase.com pleo.io spendesk.com payfit.com melio.com`)
add('crypto', `coinbase.com binance.com binance.us kraken.com crypto.com gemini.com bitstamp.net kucoin.com okx.com bybit.com bitfinex.com
  metamask.io uniswap.org opensea.io blockchain.com ledger.com trezor.io phantom.app exodus.com bitpanda.com`)
add('password_manager', `1password.com lastpass.com bitwarden.com dashlane.com keepersecurity.com nordpass.com roboform.com keepass.info`)
add('health', `mychart.com mychart.org healthcare.gov nhs.uk ameli.fr doctolib.fr doctolib.de zocdoc.com kaiserpermanente.org kp.org labcorp.com
  questdiagnostics.com teladoc.com myhealth.va.gov patientaccess.com`)
add('government', `login.gov id.me irs.gov ssa.gov usa.gov impots.gouv.fr franceconnect.gouv.fr service-public.fr ants.gouv.fr`)

/** Exact hosts (account-security pages of the big e-mail / identity providers, password-manager vault hosts). */
const HOSTS: Record<string, SensitiveCategory> = {
  'accounts.google.com': 'account_security',
  'myaccount.google.com': 'account_security',
  'account.microsoft.com': 'account_security',
  'account.live.com': 'account_security',
  'login.live.com': 'account_security',
  'login.microsoftonline.com': 'account_security',
  'mysignins.microsoft.com': 'account_security',
  'appleid.apple.com': 'account_security',
  'account.apple.com': 'account_security',
  'account.proton.me': 'account_security',
  'login.yahoo.com': 'account_security',
  'books.zoho.com': 'payments', // Q-SEC2: Zoho Books / Payroll / Expense only (zoho.com is also mail, CRM, docs)
  'books.zoho.eu': 'payments',
  'payroll.zoho.com': 'payments',
  'expense.zoho.com': 'payments',
  'pass.proton.me': 'password_manager',
  'passwords.google.com': 'password_manager',
}

/** Government / military suffixes (incl. country second levels) and bank TLDs. */
const GOV_SUFFIX = /(?:^|\.)(?:gov|mil)(?:\.[a-z]{2})?$|(?:^|\.)gouv\.[a-z]{2}$|(?:^|\.)gob\.[a-z]{2}$|(?:^|\.)go\.(?:jp|kr|id|th)$|(?:^|\.)gc\.ca$|(?:^|\.)europa\.eu$|(?:^|\.)bund\.de$|(?:^|\.)admin\.ch$/
const BANK_TLD = /\.(?:bank|insurance)$/
/** A registrable name that says it is a bank / credit union ("mybank", "first-community-bank", "navyfcu"), minus well-known non-banks. */
const BANK_WORDS = new Set(['bank', 'banking', 'banque', 'banca', 'banco', 'bancorp', 'creditunion', 'sparkasse', 'volksbank', 'raiffeisen'])
const NOT_A_BANK = new Set(['bankrate.com', 'foodbank.org', 'bankofbooks.com', 'datebank.com', 'piggybank.com'])
function bankLikeLabel(label: string): boolean {
  return label.split('-').some((p) => BANK_WORDS.has(p) || (p.length > 4 && (p.endsWith('bank') || p.endsWith('banking'))) || (p.length > 3 && p.endsWith('fcu')))
}
/** Account-security paths on any site (password, two-step verification, recovery, sign-in options). */
const SECURITY_PATH = /(?:^|\/)(?:security|2fa|2sv|two-?factor|mfa|recovery|password|passwords|change-?password|reset-?password|app-?passwords|signinoptions|authenticator|passkeys?)(?:\/|$|[?#])/i
/** A form that moves money, wherever it is (page facts). */
const MONEY_FORM_PATH = /(?:^|\/)(?:transfer|transfers|wire|wires|payee|payees|send-?money|withdraw|withdrawal|iban|beneficiar(?:y|ies))(?:\/|$|[?#])/i

export interface SensitiveHit {
  category: SensitiveCategory
  /** How it was recognised (shown in the effective-rules view). */
  via: 'list' | 'suffix' | 'name' | 'path' | 'form'
  host: string
}

function hostOf(url: string | undefined): string | undefined {
  const u = parseUrl(url)
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return undefined
  return u.hostname.toLowerCase().replace(/\.+$/, '')
}

const SIGN_IN_PATH = /(?:^|\/)(?:log-?in|log-?on|sign-?in|sign-?on|signup|sign-up|register|sso|oauth2?|authenticate|auth|account|accounts|my-?account|myaccount|portal|dashboard|upload|apply|file|pay|payment|checkout)(?:[/?#.;]|$)/i

/**
 * RES3 (RULED 13 Dec 2026, the team): the only government pages that need no question when the agent was SHOWN the link and only reads: a government SUFFIX host (never a listed portal: login.gov, irs.gov, ssa.gov, healthcare.gov ... are `via: 'list'`)
 * whose address is no sign-in / account / security / payment path. Pure address test; the caller still checks that the open is a plain navigation, that the address was shown, and that no credential is in play.
 */
export function isPlainGovReadAddress(url: string | undefined): boolean {
  const hit = sensitiveCategoryOfUrl(url)
  if (!hit || hit.category !== 'government' || hit.via !== 'suffix') return false
  const u = parseUrl(url)
  if (!u || u.username || u.password) return false
  const path = (() => { try { return decodeURIComponent(u.pathname) } catch { return u.pathname } })()
  return !SIGN_IN_PATH.test(path) && !SECURITY_PATH.test(path)
}

/** The category of a page URL (domain list, suffixes, bank-like names, security paths), or undefined. Pure and local. */
export function sensitiveCategoryOfUrl(url: string | undefined): SensitiveHit | undefined {
  const host = hostOf(url)
  if (!host) return undefined
  const exact = HOSTS[host]
  if (exact) return { category: exact, via: 'list', host }
  const domain = getDomain(host, { allowPrivateDomains: true }) ?? host
  // the domain list matches the host or any parent of it that is LISTED (login.gov under .gov, www.nhs.uk under the nhs.uk suffix).
  // Only listed names match, so a look-alike such as chase.com.evil.test never does (its parents are com.evil.test, evil.test).
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) {
    const c = DOMAINS[h]
    if (c) return { category: c, via: 'list', host }
  }
  if (GOV_SUFFIX.test(host)) return { category: 'government', via: 'suffix', host }
  if (BANK_TLD.test(host)) return { category: 'banking', via: 'suffix', host }
  const label = domain.split('.')[0] ?? ''
  if (!NOT_A_BANK.has(domain) && bankLikeLabel(label)) return { category: 'banking', via: 'name', host }
  const u = parseUrl(url)
  if (u && SECURITY_PATH.test(u.pathname)) return { category: 'account_security', via: 'path', host }
  return undefined
}

// ---- recording exclusion (RP-2, replay/sensitive-sites.ts re-exports these) -------------------------------------------------------
// Never screenshotting a page is cheap to get wrong in the safe direction, so recording uses the policy list above PLUS a broader
// whole-word heuristic on host parts (health / patient / clinic words, brand names). The broader words never drive policy decisions
// ("gemini" is also Google's AI, "wise" / "ing" are ordinary words): they only stop screenshots.
const RECORDING_WORDS = new Set<string>([
  'bank', 'banking', 'netbanking', 'onlinebanking', 'ebanking', 'creditunion', 'cu', 'paypal', 'venmo', 'wise', 'revolut', 'monzo', 'n26', 'klarna', 'zelle', 'cashapp', 'stripe',
  'chase', 'wellsfargo', 'bankofamerica', 'citibank', 'capitalone', 'usbank', 'pnc', 'tdbank', 'hsbc', 'barclays', 'lloyds', 'natwest', 'santander', 'bnpparibas', 'societegenerale',
  'creditagricole', 'labanquepostale', 'boursorama', 'ing', 'abnamro', 'rabobank', 'commerzbank', 'deutsche-bank', 'unicredit', 'intesasanpaolo', 'sparkasse', 'postbank',
  'schwab', 'fidelity', 'vanguard', 'etrade', 'robinhood', 'interactivebrokers', 'coinbase', 'binance', 'kraken', 'gemini', 'bitstamp', 'bitpanda',
  'mychart', 'myhealth', 'patient', 'patients', 'health', 'healthcare', 'clinic', 'clinics', 'hospital', 'hospitals', 'medical', 'medicare', 'medicaid', 'nhs', 'pharmacy',
  'labcorp', 'questdiagnostics', 'kaiser', 'anthem', 'cigna', 'aetna', 'unitedhealthcare', 'doctolib', 'zocdoc', 'ameli', 'telehealth',
])
const RECORDING_JOINED = /(bankofamerica|wellsfargo|capitalone|usbank|tdbank|deutschebank|societegenerale|creditagricole|interactivebrokers|questdiagnostics|unitedhealthcare)/

/** True when pages of this host are never recorded: every policy category above, plus the broader name words. */
export function isSensitiveHostForRecording(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return false
  if (sensitiveCategoryOfUrl(`https://${host}/`)) return true
  const parts = host.split(/[.\-_]+/).filter(Boolean)
  for (const part of parts) {
    if (RECORDING_WORDS.has(part)) return true
    if (part.length > 4 && (part.endsWith('banking') || part.endsWith('bank'))) return true
    if (/^(patient|health|medical|clinic)[a-z]{3,}$/.test(part)) return true
  }
  return RECORDING_JOINED.test(parts.join(''))
}

/**
 * The category of the page an action happens on: the top page, the frame of the target, and (page facts) a form that moves money.
 * The destination of a navigation is NOT the page acted on: opening a bank's site is reading it.
 */
export function sensitiveCategoryOf(facts: ActionFacts): SensitiveHit | undefined {
  const frames = [facts.target?.frameUrl, ...(facts.fields ?? []).map((f) => f.target.frameUrl)]
  for (const u of [facts.url, ...frames]) {
    const hit = sensitiveCategoryOfUrl(u)
    if (hit) return hit
  }
  const action = facts.target?.formAction ?? facts.fields?.find((f) => f.target.formAction)?.target.formAction
  const a = parseUrl(action, facts.url)
  if (a && MONEY_FORM_PATH.test(a.pathname)) return { category: 'payments', via: 'form', host: a.hostname.toLowerCase() }
  const listed = sensitiveCategoryOfUrl(action)
  if (listed) return { ...listed, via: listed.via === 'list' ? 'list' : 'form' }
  return undefined
}

// CUT10 (row 12): `applySensitivePack` (the locked ask on a consequential write) moved to policy/sensitive-pack.ts, the deciding half, which a release build swaps for a stand-in. This module keeps
// the collector: which category a page address belongs to, the packs' labels and the relax flags.
