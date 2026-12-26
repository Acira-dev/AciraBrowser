// SPDX-License-Identifier: AGPL-3.0-only
// What an account operation is, plus the small validators the Google / Microsoft operations share.
// An operation is pure: it gets an authenticated ApiClient and VALIDATED arguments and returns plain JSON-able data. Whether it may run at all
// is decided before it is ever called (dispatcher gate: every write asks; reads ask until the person trusts the account's reads).

import { z } from 'zod'
import { IntegrationError } from '../util'
import type { ApiClient } from './api'

export type WorkspaceProvider = 'google' | 'microsoft'

export interface WorkspaceOp<A = any> {
  /** Tool name inside the provider, e.g. `gmail_search`; the agent sees `<provider>__<name>`. */
  name: string
  /** Which of the person's chosen services this belongs to (the scopes asked at sign-in follow the services). */
  service: string
  title: string
  description: string
  effect: 'read' | 'write'
  /** One more thing the person should know before approving (shown in the tool description to the model and on the card). */
  notifies?: boolean
  schema: z.ZodType<A>
  run(api: ApiClient, args: A, signal: AbortSignal, env?: OpEnv): Promise<unknown>
}

/** A file to attach to an outgoing message (the evidence page of a shared report). */
export interface Attachment {
  name: string
  mime: string
  bytes: Uint8Array
}

/** What only the manager knows: the evidence file of the share run that is calling (never of any other run). */
export interface OpEnv {
  evidence?: () => Promise<Attachment | undefined>
}

/** Largest attachment each service takes in a plain send call (Gmail's raw message, Graph's inline fileAttachment). */
export const MAX_ATTACH = { google: 18_000_000, microsoft: 3_000_000 } as const

export const EMAIL = /^[^\s@<>"',;()[\]\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/

export const email = z.string().trim().max(254).regex(EMAIL, 'An e-mail address like name@example.com')
export const emails = (max = 20): z.ZodArray<typeof email> => z.array(email).min(1).max(max)

/** An id as the Google / Microsoft APIs make them (no path characters). */
export const googleId = z.string().trim().regex(/^[A-Za-z0-9_-]{5,200}$/, 'An id from a previous result')
export const graphId = z.string().trim().regex(/^[A-Za-z0-9_=+\-.!]{5,300}$/, 'An id from a previous result')

export const isoDateTime = z.string().trim().max(40).regex(/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/, 'ISO 8601, like 2026-11-20T15:00:00+01:00')

/** An ISO date-time (or date) as UTC ISO; `fallbackMs` when absent. An unparseable value is an expected error, not a crash. */
export function toIso(s: string | undefined, fallbackMs: number): string {
  if (!s) return new Date(fallbackMs).toISOString()
  const t = Date.parse(s.includes(' ') && !s.includes('T') ? s.replace(' ', 'T') : s)
  if (Number.isNaN(t)) throw new IntegrationError('invalid', 'That date is not valid.')
  return new Date(t).toISOString()
}

/** A header value can never carry a line break (header injection) or control characters. */
export function headerValue(v: string, max = 300): string {
  // eslint-disable-next-line no-control-regex
  return v.replace(new RegExp('[\u0000-\u001f\u007f\u2028\u2029]+', 'g'), ' ').trim().slice(0, max)
}

/** RFC 2047 encoding for a header value that is not plain ASCII. */
export function encodeHeader(v: string): string {
  const clean = headerValue(v, 200)
  // eslint-disable-next-line no-control-regex
  return /^[ -~]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`
}

export interface RawMail {
  to: string[]
  cc?: string[]
  subject: string
  body: string
}

const wrap76 = (b64: string): string => b64.replace(/(.{76})/g, '$1\r\n')

/** A file name that cannot break out of a header: no quotes, slashes, line breaks or control characters. */
export function safeFileName(name: string): string {
  return headerValue(name, 80).replace(/["\\/;]/g, '_') || 'attachment'
}

/** An RFC 5322 message as base64url (Gmail's `raw`): plain text, or text + one attachment (multipart/mixed). */
export function buildRawMail(m: RawMail, attachment?: Attachment, boundary = `acira-${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`): string {
  const head = [
    `To: ${m.to.map((a) => headerValue(a, 254)).join(', ')}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.map((a) => headerValue(a, 254)).join(', ')}`] : []),
    `Subject: ${encodeHeader(m.subject)}`,
    'MIME-Version: 1.0',
  ]
  const textPart = wrap76(Buffer.from(m.body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64'))
  if (!attachment) {
    return Buffer.from([...head, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', textPart].join('\r\n'), 'utf8').toString('base64url')
  }
  const file = safeFileName(attachment.name)
  const mime = /^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(attachment.mime) ? attachment.mime : 'application/octet-stream'
  const lines = [
    ...head,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    textPart,
    `--${boundary}`,
    `Content-Type: ${mime}; name="${file}"`,
    `Content-Disposition: attachment; filename="${file}"`,
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(attachment.bytes).toString('base64')),
    `--${boundary}--`,
    '',
  ]
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url')
}

/** Tags out, entities folded: only used to make an HTML mail readable; the result is still untrusted text. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

export const clipText = (s: unknown, n: number): string => {
  const t = typeof s === 'string' ? s : ''
  return t.length > n ? `${t.slice(0, n)}\n[truncated]` : t
}

/** Escapes a value placed inside single quotes in a Drive / OneDrive query. */
export const quoteSingle = (s: string): string => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")

/** Runs `fn` over `items` with a small concurrency (one slow item never starts a hundred requests). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}
