// SPDX-License-Identifier: AGPL-3.0-only
// FIX-1 (GAPC-E2): WHO a send reaches, counted from a source that is not cut. The accessibility outline shortens a long "To:" paragraph after about four addresses, so a
// count made only from it never passed the "more than 5 recipients asks even under an Allow" line (a message to 7 people was sent with no question). The sources here:
//   - the compose scope's own fields / To: Cc: Bcc: lines / chips, read from the DOM by cdp/evidence.ts (`PageEvidence.recipients`), de-duplicated;
//   - the page's visible text after a To: / Cc: / Bcc: marker (whole, not the outline's cut);
//   - the outline itself, only to notice that a recipient line was cut ("...").
// Fail closed: when a recipient field or line exists but its list was cut ("...", "and 3 more", a frame Acira cannot open), the fact is `unknown` and a send under an Allow asks
// once. A page with NO recipient field or line (a chat box, a contact form) is not unknown: nobody was named, nothing was cut. Pure and deterministic; never a model's reading.

import type { PageEvidence } from '../contracts'

export interface RecipientRead {
  /** Every e-mail address found (lower case, de-duplicated). */
  emails: string[]
  /** How many people the send reaches as far as the page says (>= emails.length; names with no address count too; "and 3 more" adds 3). */
  count: number
  /** A recipient field or line exists and its list was NOT read to the end. */
  unknown: boolean
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
const CUT_END = /(?:…|\.{3})["'\s)\]]*$/
// "and 3 more", "+3", "3 others", "3 more recipients" and the common translations: a count the page names but did not list
const MORE_WORDS = '(?:more|others?|autres?|otros?|andere|weitere|altri|outros|diğer|другие|ещё|еще|其他|他|その他|외|إضافي|और)'
const MORE_N = new RegExp(`(?:(?:^|[\\s,;(])\\+\\s?(\\d{1,3})\\s*(?=$|[,;)\\]])|\\b(\\d{1,3})\\s+${MORE_WORDS}(?![\\p{L}])|\\b(?:and|et|y|und|e|ve|и)\\s+(\\d{1,3})\\s+(?:${MORE_WORDS}|recipients?|people))`, 'giu')
const MORE_TEST = new RegExp(MORE_N.source, 'iu')
const MARKER = /(?:^|[\s>])(to|cc|bcc|recipients?|send to|sent to)\s*[:：]/gi
const NEXT_FIELD = /\b(?:subject|from|reply-?to|message|body|date|sent)\s*[:：]/i

interface Parsed {
  ids: Set<string>
  emails: Set<string>
  cut: boolean
  more: number
}

/** Entries of one recipient text: addresses and names split on , ; and line breaks; `<a@b>` display forms count once. */
function parseSource(text: string, namesCount: boolean): Parsed {
  const out: Parsed = { ids: new Set(), emails: new Set(), cut: false, more: 0 }
  const t = String(text ?? '').slice(0, 6000)
  if (CUT_END.test(t.trim())) out.cut = true
  for (const m of t.matchAll(MORE_N)) {
    const n = Number(m[1] ?? m[2] ?? m[3])
    if (Number.isFinite(n) && n > 0) {
      out.cut = true
      out.more = Math.max(out.more, n)
    }
  }
  for (const entry of t.split(/[,;，；、\n\r]+/)) {
    const e = entry.trim()
    if (e.length < 2) continue
    const found = e.match(EMAIL)
    if (found) {
      for (const a of found) {
        const k = a.toLowerCase()
        out.emails.add(k)
        out.ids.add(k)
      }
    } else if (namesCount && !MORE_TEST.test(e) && !CUT_END.test(e) && /\p{L}/u.test(e) && e.length <= 120) {
      out.ids.add(`n:${e.toLowerCase().replace(/\s+/g, ' ')}`)
    }
  }
  return out
}

/** Text after each To: / Cc: / Bcc: marker of a flattened page text, up to the next field word; emails only (the flattened text has no line structure to count names by). */
function labelledSegments(text: string | undefined): string[] {
  if (!text) return []
  const segs: string[] = []
  const t = text.slice(0, 60_000)
  MARKER.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = MARKER.exec(t)) !== null && segs.length < 12) {
    const from = m.index + m[0].length
    let seg = t.slice(from, from + 6000)
    const stop = NEXT_FIELD.exec(seg)
    if (stop) seg = seg.slice(0, stop.index)
    segs.push(seg)
  }
  return segs
}

const AX_LABELLED = /\b(?:to|cc|bcc|recipients?)\s*[:：]/i

/**
 * What the page says about the send's recipients. `evidence.recipients` (the DOM read) is the authority when it is there and complete; the visible text adds addresses; an outline
 * line that is cut ("To: a@x, b@x, c@x...") with no complete DOM read behind it makes the list unknown.
 */
export function readRecipients(evidence?: Pick<PageEvidence, 'axSlice' | 'visibleText' | 'recipients'>): RecipientRead {
  const rec = evidence?.recipients
  const emails = new Set<string>()
  let biggest = 0
  let more = 0
  let cut = false

  const take = (p: Parsed): void => {
    for (const e of p.emails) emails.add(e)
    biggest = Math.max(biggest, p.ids.size)
    more = Math.max(more, p.more)
    if (p.cut) cut = true
  }
  if (rec) {
    for (const f of rec.fields ?? []) take(parseSource(f, true))
    for (const l of rec.lines ?? []) take(parseSource(l, true))
    // chips carry addresses only (an attachment or filter chip is not a person)
    const chipEmails = new Set<string>()
    for (const c of rec.chips ?? []) for (const a of String(c).match(EMAIL) ?? []) chipEmails.add(a.toLowerCase())
    for (const e of chipEmails) emails.add(e)
    biggest = Math.max(biggest, chipEmails.size)
    if (rec.opaque) cut = true
  }
  for (const seg of labelledSegments(evidence?.visibleText)) {
    const p = parseSource(seg, false)
    // a flattened text cannot tell where a cut list ends: its "..." is not evidence on its own, only the DOM read's
    for (const e of p.emails) emails.add(e)
    biggest = Math.max(biggest, p.emails.size)
    more = Math.max(more, p.more)
  }
  const count = Math.max(emails.size, biggest) + more

  // the outline cut a recipient line and the DOM read did not see the whole list: unknown
  let axCut = false
  for (const line of (evidence?.axSlice ?? '').split('\n')) if (AX_LABELLED.test(line) && CUT_END.test(line.trim())) axCut = true
  const domComplete = !!rec && !cut
  const unknown = (!!rec && cut) || (axCut && !domComplete)
  return { emails: [...emails], count, unknown }
}
