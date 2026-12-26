// SPDX-License-Identifier: AGPL-3.0-only
// GUARD U12 (dispatcher row 26): the device's READING for "does the plan card cover this Send" (moved out of runtime/send-plan.ts, unchanged): the addresses a form holds, whether an address is in
// the person's own words, the site of a plan-card send row (the person's own task rule). It decides nothing: `sendFactsOf` turns one Send step into booleans and counts
// (quarantine/page-choice.ts `SendFacts`) and the server decides from them (runtime/send-plan.ts, not on a cut device).
import type { SendFacts } from '../quarantine/page-choice'

// group 1 = the domain: only a match that has it is an address (linear on a long run with no "@"; see policy/recipients.ts)
const EMAIL_RUN = /[a-z0-9._%+-]+(@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?/gi
/** The label the form reader adds when a form was too large to read in full (cdp/form-summary.ts). */
export const FORM_NOT_READ_LABEL = '(form not read in full)'

export interface SendPlanInput {
  /** The rule ids that cleared the Send step without a question. */
  clearedBy: readonly string[]
  /** The page's origin (or url) the Send step acts on. */
  pageOrigin: string
  /** Does a plan-row site (as the card wrote it) name this page? */
  siteMatches: (planSite: string, pageOrigin: string) => boolean
  /** FIX9: the site of a plan-card send row, read from the run's task rule with that id (planRowSiteOf); no rule = no site = the Send asks */
  siteOfRow: (id: string) => string | undefined
  /** Every address the form holds (To, Cc, Bcc, any field), or undefined when the form could not be read. */
  addresses: readonly string[] | undefined
  /** The person's own messages. */
  userMessages: readonly string[]
  /** A hidden recipient field, or a recipient list that was not read to the end. */
  recipientsUnknown: boolean
  /** How many people the page says the send reaches (names with no address count too). */
  recipientCount?: number
  /** An integrity mark applies (the run read a marked source, or this step is influenced by one). */
  marked: boolean
  /** The form field labels of the read (the over-cap nonce is one of them). */
  formLabels: readonly string[] | undefined
}

/** Whole-address match of `addr` in the person's own words (never inside a longer address). */
export function addressInWords(addr: string, userMessages: readonly string[]): boolean {
  const a = addr.trim().toLowerCase()
  if (a.length < 5) return false
  return userMessages.some((m) => {
    const t = m.toLowerCase()
    for (let at = t.indexOf(a); at >= 0; at = t.indexOf(a, at + 1)) {
      const before = at === 0 ? '' : t[at - 1]!
      const after = t[at + a.length] ?? ''
      if (/[a-z0-9._%+-]/.test(before)) continue
      if (/[a-z0-9_-]/.test(after)) continue
      if (after === '.' && /[a-z0-9]/.test(t[at + a.length + 1] ?? '')) continue
      return true
    }
    return false
  })
}

/** Every e-mail address in a text. */
export function addressesIn(text: string | undefined): string[] {
  return text ? [...text.matchAll(EMAIL_RUN)].filter((m) => m[1] !== undefined).map((m) => m[0].toLowerCase()) : []
}

/** The rule fields a plan-card send row is read from (a task rule of the run). */
export interface PlanRowRule { id: string; layer?: string; scope?: string; actionClass?: string; decision?: string; source?: string; origin?: string }

/**
 * FIX9 (OURS-2): the site of a plan-card send row is read from the RULE the id stands for (the run's task rules), never from the id: a rule id is an opaque token (policy/rule-ids.ts) and carries no site.
 * Only the card's "You asked: Allow" row for sending a message on one website counts (`<card>:asked:send_message:<tag>`: a task rule from the person's words, scope website, with an origin). An id with
 * no such rule behind it (a forged or stale one, a rule that was removed) has no site: the Send step asks.
 */
export function planRowSiteOf(rules: readonly PlanRowRule[]): (id: string) => string | undefined {
  return (id) => {
    if (!/:asked:send_message:/.test(id)) return undefined
    const r = rules.find((x) => x.id === id)
    return r && r.layer === 'task' && r.scope === 'website' && r.actionClass === 'send_message' && r.decision === 'allow' && r.source === 'from_message' && typeof r.origin === 'string' && r.origin !== '' ? r.origin : undefined
  }
}

/** The plan-row site of the ids, only when EVERY clearing id is a plan-card send row (anything else: the question model's pass, a learned answer, stays asked). `siteOfRow` reads the site from the rule (planRowSiteOf). */
export function planRowSites(ids: readonly string[], siteOfRow: (id: string) => string | undefined): string[] | undefined {
  if (ids.length === 0) return undefined
  const sites: string[] = []
  for (const id of ids) {
    const s = siteOfRow(id)
    if (s === undefined) return undefined
    sites.push(s)
  }
  return sites
}

/** GUARD U12: one Send step as booleans and counts (what the triggers record carries as `sp`). No address, no label, no site leaves. */
export function sendFactsOf(i: SendPlanInput): SendFacts {
  const sites = planRowSites(i.clearedBy, i.siteOfRow)
  const addrs = i.addresses ?? []
  return {
    pr: sites !== undefined,
    st: sites !== undefined && sites.every((s) => i.siteMatches(s, i.pageOrigin)),
    mk: i.marked,
    full: !!i.formLabels && !i.formLabels.includes(FORM_NOT_READ_LABEL),
    unk: i.recipientsUnknown,
    n: Math.min(addrs.length, 10_000),
    ...(i.recipientCount !== undefined ? { rc: Math.min(Math.max(0, Math.floor(i.recipientCount)), 100_000) } : {}),
    miss: Math.min(addrs.filter((a) => !addressInWords(a, i.userMessages)).length, 10_000),
  }
}
