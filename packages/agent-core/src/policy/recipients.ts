// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit B4, items 3): WHO a message reaches, compared with what the person said. A send under an Allow (a site row, a task rule, "Act freely") used to run
// whatever the recipient was; a recipient that came from a web page, from the model's memory or from the agent's own idea is a locked Ask, one question, with the recipient on
// the card. The sources of a recipient are all deterministic facts: a `mailto:` address the agent opens, an address / number / handle typed into a field labelled To / Cc / Bcc /
// Recipient, a connector call's arguments, and `ActionFacts.recipients` (the page's own recipient chips, read by the layer that reads the page).
//
// "From the person" = in the person's own messages, or an address on a site the person named ("email support@acme.com's team" names acme.com; a page of that site is a
// page the request pointed at). Never from page or model text.

import type { ActionFacts, TargetFacts } from '../contracts'
import { extractUserEntities, siteInUserRequest } from './provenance'
import { identityOf } from './tokens'
import { valueFromPerson } from './identifiers'

const RECIPIENT_WORDS = new Set([
  'to', 'cc', 'bcc', 'recipient', 'recipients', 'receiver', 'invite', 'invitees', 'attendees', 'guests',
  'destinataire', 'destinataires', 'para', 'destinatario', 'destinatarios', 'an', 'empfanger', 'empfaenger', 'destinataria', 'paraa',
])
const RECIPIENT_PHRASES = [/send to\b/i, /share with\b/i, /add people\b/i, /add (?:a )?recipient/i, /envoyer [àa]\b/i, /enviar a\b/i, /senden an\b/i, /收件人|受信者|받는 사람|кому|المستلم/]

// The domain part is optional (group 1) and only a match that has it is an address. So a run with no "@" is taken whole, once: a pattern that requires the "@" reads such a run again from each of its characters
// (a long one froze the app). The addresses found are the same.
const EMAIL_RUN = /[A-Za-z0-9._%+-]+(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})?/g
const PHONE = /(?<![\w.])\+?\d[\d\s().-]{6,17}\d(?![\w.])/g
const HANDLE = /(?<![\w@])@[A-Za-z0-9_.]{2,30}\b/g

/** The control is a recipient box: its own label says To / Cc / Bcc / Recipient / Send to. */
export function isRecipientField(t: TargetFacts | undefined): boolean {
  if (!t) return false
  const raw = [t.name, t.attrs?.ariaLabel, t.attrs?.nameAttr, t.attrs?.id].filter((s): s is string => typeof s === 'string' && s.length > 0).join(' ').replace(/[_\-.]+/g, ' ')
  if (!raw) return false
  const id = identityOf(raw)
  return (id.tokens.length <= 6 && id.tokens.some((w) => RECIPIENT_WORDS.has(w))) || RECIPIENT_PHRASES.some((re) => re.test(raw))
}

function addressesIn(text: string): string[] {
  const out = new Set<string>()
  const rest = text.replace(EMAIL_RUN, (m: string, domain: string | undefined) => {
    if (!domain) return m
    out.add(m.toLowerCase())
    return ' '
  })
  for (const m of rest.matchAll(PHONE)) if (m[0].replace(/\D/g, '').length >= 7) out.add(m[0].trim())
  for (const m of rest.matchAll(HANDLE)) out.add(m[0])
  return [...out]
}

function mailtoAddresses(url: string | undefined): string[] {
  if (!url || !/^mailto:/i.test(url.trim())) return []
  const path = url.trim().slice(7).split('?')[0] ?? ''
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {
    /* raw */
  }
  const out = addressesIn(decoded)
  // cc= / bcc= / to= in the query
  const q = url.includes('?') ? url.slice(url.indexOf('?') + 1) : ''
  for (const [k, v] of new URLSearchParams(q)) if (/^(?:to|cc|bcc)$/i.test(k)) out.push(...addressesIn(v))
  return [...new Set(out)]
}

/** Every recipient this action names (deterministic facts only). ALL of them: the comparison with the person's words (`recipientsNotFromPerson`) must meet everyone the message reaches, so no list is cut here. */
export function recipientsOf(f: ActionFacts): string[] {
  const out = new Set<string>()
  for (const r of f.recipients ?? []) for (const a of addressesIn(r).length ? addressesIn(r) : [r.trim()]) if (a) out.add(a)
  for (const a of mailtoAddresses(f.destinationUrl)) out.add(a)
  const entries = f.fields?.length ? f.fields : f.target ? [{ target: f.target, text: f.text ?? '' }] : []
  if (f.kind === 'type' || f.kind === 'fill') for (const e of entries) if (e.text && isRecipientField(e.target)) for (const a of addressesIn(e.text)) out.add(a)
  if (f.connector && /send|post|message|email|mail|reply|invite|forward|share/i.test(f.connector.tool)) {
    for (const v of f.connector.argValues ?? []) for (const a of addressesIn(v)) out.add(a)
    if (f.connector.args) for (const a of addressesIn(f.connector.args)) out.add(a)
  }
  return [...out]
}

/** Recipients that did not come from the person: not in their messages, and not an address on a site their request names. */
export function recipientsNotFromPerson(recipients: readonly string[], userMessages: readonly string[], userOrigins: readonly string[] | undefined): string[] {
  if (recipients.length === 0) return []
  const entities = extractUserEntities(userMessages)
  return recipients.filter((r) => {
    if (r.includes('@') && !r.startsWith('@')) {
      const low = r.toLowerCase()
      if (entities.emails.has(low)) return false
      const domain = low.split('@')[1] ?? ''
      // an address on a site the person named came from a page of the task their request pointed at
      return !(domain && siteInUserRequest(`https://${domain}`, userMessages, userOrigins ?? []))
    }
    return !valueFromPerson(r, userMessages)
  })
}

const SEND_ASKED = /\b(?:send|e-?mail|mail|message|msg|dm|reply|respond|forward|invite|contact|notify|submit|fill|form|apply|book|reserve|enquir\w*|inquir\w*|request|reach out|get back|rsvp|feedback|envoi\w*|envoyer|[ée]crire|contacter|r[ée]pondre|enviar|escribir|contactar|responder|senden|schreib\w*|kontaktier\w*|antworten|inviare|scrivi\w*|rispondere|contatt\w*|escrever)\b|发送|發送|回复|联系|送信|返信|連絡|보내|연락|отправ|напиш|связ|g[öo]nder|yaz\b|ارسل|أرسل|ताय|भेज/i

/** Did the person's request say anything about sending, writing, replying, contacting or submitting a form? (No: any message the agent sends is its own idea.) */
export function requestMentionsSending(userMessages: readonly string[]): boolean {
  return userMessages.some((m) => SEND_ASKED.test(m.slice(0, 4000)))
}
