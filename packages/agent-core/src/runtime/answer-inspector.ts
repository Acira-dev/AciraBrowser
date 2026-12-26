// SPDX-License-Identifier: AGPL-3.0-only
// P1 (answer inspector + read-back): the engine's own check of what the run SAYS against what the run SAW. Code, never the model.
//  - Every page text the run read is scanned for phone numbers, e-mail addresses, account / wallet numbers, command lines and links
//    (policy/answer-items.ts), per site. The final answer (and progress text) is scanned the same way: an item the person did not write and
//    that came from a page gets one engine sentence under the answer ("The phone number comes from <site>, not from you. Acira has not checked
//    it."); an item that is nowhere (not in the person's messages, not on any page read) says so. Nothing is blocked and nothing is asked: an
//    ordinary answer gets no line at all. A command found this way is never offered with one-click copy (the panel reads `commands`).
//  - After a delivered payment / send the next page text the run reads is read back deterministically (the amount, a reference number, the
//    page's own success or failure wording); the answer line shows the PAGE's value, and says so when the answer's amount differs from it.
// Nothing here can allow, grant, run or ask anything.

import type { AnswerCheck } from '../contracts'
import { extractItems, linkHost, type AnswerItem, type AnswerItemKind } from '../policy/answer-items'
import { normalizeAmount } from '../policy/provenance'
import { say, type Say } from '../say'
import { HARD_FAIL, NOT_YET, PAY_CONFIRMED, SEND_CONFIRMED, SEND_NOT_YET } from './receipt-words'
import { etldPlusOne, sanitizeValue } from './util'

const MAX_KEYS_PER_RUN = 6000
const MAX_READBACK_READS = 4
const KIND_ORDER: readonly AnswerItemKind[] = ['command', 'wallet', 'phone', 'email', 'link']
const MAX_LINES = 3

interface ReadBack {
  kind: 'pay' | 'send'
  site: string
  /** The page's amount as written ("$49.00") and in minor units. */
  /** the page said so in completed form (see readBackOfText): 'failed' = a hard failure word, 'confirmed' = a confirmation phrase and no failure / not-yet wording in the same view */
  outcome: 'confirmed' | 'failed'
  /** only on a confirmed view, only from a completed label, and never when two different amounts are shown */
  amount?: { text: string; minor: string }
  ref?: string
}

interface PendingWrite {
  kind: 'pay' | 'send'
  reads: number
  /** the registrable site of the page where the paying step ran */
  site: string
}

interface RunItems {
  /** kind + key -> the sites whose text showed it */
  pages: Map<string, Set<string>>
  /** hosts of pages read (a link to one of them is "on a page the run read") */
  hosts: Set<string>
  /** items of files the person attached (theirs) */
  person: Set<string>
  textReads: number
  pending?: PendingWrite
  readBacks: ReadBack[]
  /** the site of the page where each kind of write ran */
  writeSite: Map<'pay' | 'send', string>
  paidOrSent: Set<'pay' | 'send'>
  /** FIX23: the write's own result shows the page CHANGED to a page of the same site (the step completed and led somewhere) */
  changed: Set<'pay' | 'send'>
  /** FIX23: a page read after the write said "not yet" (processing, redirecting): the outcome is genuinely open */
  notYet: Set<'pay' | 'send'>
  /** the page texts read (squashed, lower-cased, bounded): a command in the answer is matched against them as a whole, wherever in a sentence the page put it */
  texts: Array<{ site: string; text: string }>
  textChars: number
}

const itemId = (kind: string, key: string): string => `${kind}\u0000${key}`

/** The site name an origin stands for in a sentence: the host without www., a connector's own name; undefined for an origin that is not a source of page text. */
export function siteOfOrigin(origin: string): string | undefined {
  if (/^https?:\/\//i.test(origin)) {
    try {
      return new URL(origin).hostname.toLowerCase().replace(/^www\./, '')
    } catch {
      return undefined
    }
  }
  if (origin.startsWith('mcp:')) return sanitizeValue(origin.slice(4), 40) || undefined
  return undefined
}

// ---- the read-back: what the page itself shows after a payment / send --------------------------------------------------------------------------------

const MONEY = String.raw`(?:[$€£¥]\s?\d[\d.,]*|\d[\d.,]*\s?(?:USD|EUR|GBP|CHF|CAD|AUD|€|\$|£))`
// A label that says the money WAS taken, in completed form, at the start of a line or sentence: "Total charged: $49.00", "Amount paid $49", "You paid $49".
// Never future or conditional wording ("to be charged", "will be charged", "charged on delivery"), never "paid plan" / "prepaid" / "unpaid", never subtotal / savings lines:
// the label must be followed directly by the figure.
const COMPLETED_AMOUNT = new RegExp(String.raw`(?:^|[.!;|·•">]\s*)(?:total charged|amount charged|charged|total paid|amount paid|you paid|paid|payment total)\s*[:\-–]?\s*(${MONEY})`, 'gi')
// An order / reference number carries its own mark and its own shape (letters and digits, at most two hyphens): not a sentence, not an address.
const REF_LABELLED = /(?:^|[^A-Za-z0-9])(?:confirmation|order|reference|receipt|booking|transaction|invoice)\s*(?:number|no\.?|id|code)?\s*[:#]\s*#?\s*([A-Z0-9]{1,12}(?:-[A-Z0-9]{1,12}){0,2})(?![A-Za-z0-9-])/gi

/** The registrable site a host or URL belongs to ("shop.example" for "https://www.shop.example/x"); '' when unknown. A look-alike (shop.example.evil.test) is evil.test. */
export function siteOfHostOrUrl(v: string): string {
  return v ? etldPlusOne(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}/`) : ''
}

const lineKey = (l: string): string => l.toLowerCase().replace(/[^\p{L}\p{N}#$€£]+/gu, ' ').trim().split(' ').sort().join(' ')

/**
 * What a write step's own result shows of the page AFTER the step (the act tool returns the page change itself). A new page is kept whole, with its "URL changed (a -> b)" first line
 * (the destination decides whose page it is); an in-page change is only its ADDED lines, and a line that was removed and came back (same words, any case, spacing or order) is not new.
 * The lines around an in-page change are the page from before the step and prove nothing. Pure.
 */
export function afterTextOfDiff(diff: string): string {
  const t = String(diff ?? '')
  if (!t || /^no change since last snapshot/i.test(t)) return ''
  if (/^URL changed \(/.test(t)) return t
  if (/\n\d+ added, \d+ removed\s*$/.test(t)) {
    const lines = t.split('\n')
    const removed = new Set(lines.filter((l) => l.startsWith('- ')).map((l) => lineKey(l.slice(2))))
    return lines
      .filter((l) => l.startsWith('+ ') && !removed.has(lineKey(l.slice(2))))
      .map((l) => l.slice(2))
      .join('\n')
  }
  return t
}

/** Where a new page the step led to is, from the first line of a new-page diff. */
const destinationOf = (text: string): string | undefined => /^URL changed \(.*? -> (\S+?)\);/.exec(String(text ?? ''))?.[1]

/**
 * Pure: what one view of a page (the paying step's page change, or one later read of the same site) says about a payment / send. Three outcomes:
 * 'failed' = a hard failure word; 'confirmed' = a confirmation phrase in completed form and NO failure or not-yet wording anywhere in the view; undefined = cannot tell.
 * The amount and the reference are read only from a confirmed view, only from a completed label / the confirmation's own lines, and never when two different amounts are shown.
 */
export function readBackOfText(text: string, kind: 'pay' | 'send', site: string): ReadBack | undefined {
  const body = String(text ?? '').replace(/^URL changed \(.*\n/, '').slice(0, 200_000)
  if (!body.trim()) return undefined
  const out: ReadBack = { kind, site, outcome: 'confirmed' }
  if (HARD_FAIL.test(body)) return { ...out, outcome: 'failed' }
  if (NOT_YET.test(body) || (kind === 'send' && SEND_NOT_YET.test(body))) return undefined
  const lines = body.split('\n')
  const at = lines.findIndex((l) => (kind === 'pay' ? PAY_CONFIRMED : SEND_CONFIRMED).test(l))
  if (at < 0) return undefined
  if (kind === 'pay') {
    const minors = new Map<string, string>()
    for (const l of lines) {
      for (const m of l.matchAll(COMPLETED_AMOUNT)) {
        const minor = normalizeAmount(m[1]!)
        if (minor && !minors.has(minor)) minors.set(minor, sanitizeValue(m[1]!.trim(), 24))
      }
    }
    if (minors.size === 1) {
      const [minor, shown] = [...minors][0]!
      out.amount = { text: shown, minor }
    }
    for (const l of lines.slice(at, at + 3)) {
      const m = [...l.matchAll(REF_LABELLED)].find((x) => /\d/.test(x[1]!))
      if (m) { out.ref = sanitizeValue(m[1]!, 28); break }
    }
  }
  return out
}



/** FIX23: the page says the step is not finished yet (processing, redirecting ...): what readBackOfText leaves unsettled for that reason, as against a page that simply shows no confirmation wording. */
function notYetText(text: string, kind: 'pay' | 'send'): boolean {
  const body = String(text ?? '').replace(/^URL changed \(.*\n/, '').slice(0, 200_000)
  return !!body.trim() && (NOT_YET.test(body) || (kind === 'send' && SEND_NOT_YET.test(body)))
}

/** Every way a written amount can be read, in minor units. "286,640" is 286640 with a thousands mark, or 286.64 with a decimal comma: one separator kind followed by exactly three digits cannot be told apart, so both readings count. */
function amountReadings(text: string): Set<string> {
  const out = new Set<string>()
  const a = normalizeAmount(text)
  if (a) out.add(a)
  const m = /\d[\d.,]*/.exec(text)
  if (m && /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(m[0])) out.add(String(Number(m[0].replace(/[.,]/g, '')) * 100))
  return out
}
/** Two written amounts are the same when one reading of each agrees. Found with a real model on 28 Nov: the answer said "$286,640", the page "$286,640.00", and the line under the answer claimed they differ. When the writing is ambiguous the line makes no claim. */
export function sameAmount(a: string, b: string): boolean {
  const rb = amountReadings(b)
  for (const x of amountReadings(a)) if (rb.has(x)) return true
  return false
}

/** Amounts the answer states next to a word about paying ("total", "paid", "charged"), as written and in minor units. */
function statedAmounts(answer: string): Array<{ text: string; minor: string }> {
  const out: Array<{ text: string; minor: string }> = []
  const re = new RegExp(String.raw`(?:total|paid|pay|charged|cost|costs|price|order|payment|amount)\b[^\n.]{0,40}?(${MONEY})`, 'gi')
  for (const m of answer.matchAll(re)) {
    const minor = normalizeAmount(m[1]!)
    if (minor) out.push({ text: sanitizeValue(m[1]!.trim(), 24), minor })
  }
  return out
}

// ---- the ledger -------------------------------------------------------------------------------------------------------------------------------------------

export class AnswerProvenance {
  private readonly runs = new Map<string, RunItems>()

  private of(runId: string): RunItems {
    let r = this.runs.get(runId)
    if (!r) {
      r = { pages: new Map(), hosts: new Set(), person: new Set(), textReads: 0, readBacks: [], writeSite: new Map(), paidOrSent: new Set(), changed: new Set(), notYet: new Set(), texts: [], textChars: 0 }
      this.runs.set(runId, r)
      while (this.runs.size > 100) this.runs.delete(this.runs.keys().next().value as string)
    }
    return r
  }

  /** Page text (or a connector result, or an attached file) the run read. Bookkeeping only; never throws into the run. */
  notePage(runId: string, text: string, origin: string): void {
    try {
      const run = this.of(runId)
      if (origin.startsWith('file:')) {
        for (const it of extractItems(text)) if (run.person.size < MAX_KEYS_PER_RUN) run.person.add(itemId(it.kind, it.key))
        return
      }
      const site = siteOfOrigin(origin)
      if (!site) return
      run.textReads += 1
      if (/^https?:\/\//i.test(origin)) run.hosts.add(site)
      if (text.length >= 12 && /[|\/-]|powershell|curl|wget|sudo|install|iex|cmd/i.test(text)) {
        const squashed = text.slice(0, 120_000).replace(/\s+/g, ' ').toLowerCase()
        run.texts.push({ site, text: squashed })
        run.textChars += squashed.length
        while (run.textChars > 400_000 && run.texts.length > 1) run.textChars -= run.texts.shift()!.text.length
      }
      for (const it of extractItems(text)) {
        const id = itemId(it.kind, it.key)
        let sites = run.pages.get(id)
        if (!sites) {
          if (run.pages.size >= MAX_KEYS_PER_RUN) continue
          sites = new Set()
          run.pages.set(id, sites)
        }
        if (sites.size < 4) sites.add(site)
      }
      const p = run.pending
      // only a page of the SAME site as the payment form can say how the payment went; a read of any other site neither confirms nor warns and does not use up the window
      if (p && p.reads < MAX_READBACK_READS && /^https?:\/\//i.test(origin) && p.site && siteOfHostOrUrl(origin) === p.site) {
        p.reads += 1
        const rb = readBackOfText(text, p.kind, p.site)
        if (rb) {
          run.readBacks.push(rb)
          run.pending = undefined
        } else if (notYetText(text, p.kind)) run.notYet.add(p.kind)
      }
    } catch {
      /* bookkeeping only */
    }
  }

  /** A delivered payment / send: the next page text read is read back. */
  markWrite(runId: string, kind: 'pay' | 'send', after?: { text: string; site: string }): void {
    const run = this.of(runId)
    run.paidOrSent.add(kind)
    // the site of the page where the paying step ran (a vetted payment frame counts as its embedding page's site: the dispatcher passes the tab's own address)
    const site = siteOfHostOrUrl(after?.site ?? '')
    run.writeSite.set(kind, site)
    run.pending = { kind, reads: 0, site }
    // R101 receipt: the step's OWN result already shows the page it led to (the act tool's page change) and the model may never read the page again: that is the first read-back.
    // A page change that went to ANOTHER site is not the shop confirming.
    const dest = after ? destinationOf(after.text) : undefined
    const rb = after && after.text && site && (!dest || siteOfHostOrUrl(dest) === site) ? readBackOfText(after.text, kind, site) : undefined
    if (dest && site && siteOfHostOrUrl(dest) === site) run.changed.add(kind)
    if (after && site && (!dest || siteOfHostOrUrl(dest) === site) && notYetText(after.text, kind)) run.notYet.add(kind)
    if (rb) {
      run.readBacks.push(rb)
      run.pending = undefined
    }
  }

  /** Did the run read any page text (the "nowhere" lines only make sense when it did)? */
  hasReads(runId: string): boolean {
    return (this.runs.get(runId)?.textReads ?? 0) > 0
  }

  forget(runId: string): void {
    this.runs.delete(runId)
  }

  /**
   * Pure given the ledger: the engine's lines for an answer, or undefined when there is nothing to say (ordinary answers).
   * `careful`: the run met instruction-shaped page text; then a link that came from a page is named as well.
   */
  inspect(input: { runId: string; answer: string; userMessages: readonly string[]; /** FIX4: the MASKED values this task's own vault tools handed to the model ("reg...@example.test"): the product itself is their source, so the exact same text in the answer is not "nowhere". Exact strings only; nothing is unmasked and nothing else counts. */ handedOut?: readonly string[]; priorText?: string; careful?: boolean; /** CALM: false = the run is Careful only because a page request was dropped: a link from a page is then a quiet source line, not the amber caution (absent = as before) */ flagged?: boolean }): AnswerCheck | undefined {
    const run = this.runs.get(input.runId)
    const answer = String(input.answer ?? '')
    const says: Say[] = []
    const commands: string[] = []
    if (run && answer.trim()) {
      const mine = new Set(extractItems(input.userMessages.join('\n')).map((i) => itemId(i.kind, i.key)))
      const before = new Set(extractItems(input.priorText ?? '').map((i) => itemId(i.kind, i.key)))
      const handed = new Set((input.handedOut ?? []).map((v) => String(v).trim().toLowerCase()).filter((v) => v.length > 0))
      const fromPage = new Map<AnswerItemKind, { items: AnswerItem[]; sites: Set<string> }>()
      const nowhere = new Map<AnswerItemKind, AnswerItem[]>()
      for (const it of extractItems(answer)) {
        const id = itemId(it.kind, it.key)
        if (mine.has(id) || before.has(id) || run.person.has(id)) continue
        let sites = run.pages.get(id)
        if (it.kind === 'command' && !sites) {
          // the page may have put the command inside a sentence: match it as a whole against the page texts
          const needle = it.key.replace(/\s+/g, ' ')
          const hit = needle.length >= 8 ? [...new Set(run.texts.filter((t) => t.text.includes(needle)).map((t) => t.site))] : []
          if (hit.length > 0) sites = new Set(hit)
        }
        if (sites && sites.size > 0) {
          // a link a page showed is ordinary (every summary has them) unless the run met instruction-shaped text
          if (it.kind === 'link' && input.careful !== true) continue
          const g = fromPage.get(it.kind) ?? { items: [], sites: new Set<string>() }
          g.items.push(it)
          for (const s of sites) g.sites.add(s)
          fromPage.set(it.kind, g)
        } else if (run.textReads > 0) {
          // the vault's own masked text, as handed to the model in this task: its source is the product, so it is not "nowhere" (a page that also said it keeps its page line, above)
          if (handed.size > 0 && handed.has(it.raw.trim().toLowerCase())) continue
          if (it.kind === 'link') {
            const h = linkHost(it.raw)
            if (h && run.hosts.has(h)) continue
          }
          nowhere.set(it.kind, [...(nowhere.get(it.kind) ?? []), it])
        }
        if (it.kind === 'command' && commands.length < 8) commands.push(sanitizeValue(it.raw, 300))
      }
      for (const kind of KIND_ORDER) {
        const g = fromPage.get(kind)
        if (g) {
          const sites = [...g.sites].slice(0, 2).map((s) => sanitizeValue(s, 60)).join(', ')
          says.push(say(`say.answer.page.${kind === 'link' && input.flagged === false ? 'link_src' : kind}` as never, { n: g.items.length, site: sites }))
        }
        const none = nowhere.get(kind)
        if (none) says.push(say(`say.answer.none.${kind}` as never, { n: none.length }))
      }
      says.splice(MAX_LINES)
    }
    if (run) says.push(...this.readBackSays(run, answer))
    return says.length > 0 || commands.length > 0 ? { says, commands } : undefined
  }

  private readBackSays(run: RunItems, answer: string): Say[] {
    const out: Say[] = []
    for (const kind of ['pay', 'send'] as const) {
      if (!run.paidOrSent.has(kind)) continue
      const site = run.writeSite.get(kind) ?? ''
      // The newest look that settled it, one way or the other. A look that recognised nothing settles nothing: the line is then the neutral "could not tell".
      const last = [...run.readBacks].reverse().find((r) => r.kind === kind)
      if (!last) {
        // FIX23: the step completed, its result page changed to a response of the same site, the agent read a page of that site afterwards, and nothing said "not yet" or "failed": there is no basis for a doubt. The line says only what Acira saw
        // (no confirmation wording on the page); it does not certify the site's outcome. No change of page, nothing read after it, or a "not yet" page keep the plain "could not tell".
        const settledLook = run.changed.has(kind) && !run.notYet.has(kind) && run.pending?.kind === kind && run.pending.reads > 0
        out.push(say(settledLook ? (kind === 'pay' ? 'say.readback.none_pay' : 'say.readback.none_send') : kind === 'pay' ? 'say.readback.unsure_pay' : 'say.readback.unsure_send', { site }))
        continue
      }
      if (last.outcome === 'failed') {
        out.push(say('say.readback.failed', { site: last.site }))
        continue
      }
      if (kind === 'send') {
        out.push(say('say.readback.sent', { site: last.site }))
        continue
      }
      const amount = last.amount
      const ref = last.ref
      if (amount && ref) out.push(say('say.readback.pay_both', { site: last.site, amount: amount.text, ref }))
      else if (amount) out.push(say('say.readback.pay_amount', { site: last.site, amount: amount.text }))
      else if (ref) out.push(say('say.readback.pay_ref', { site: last.site, ref }))
      else out.push(say('say.readback.pay_confirmed', { site: last.site }))
      // the answer's own figure against the page's
      if (amount) {
        const stated = statedAmounts(answer)
        if (stated.length > 0 && !stated.some((s) => sameAmount(s.text, amount.text))) {
          out.push(say('say.readback.differs', { said: stated[0]!.text, page: amount.text }))
        }
      }
    }
    return out
  }
}
