// SPDX-License-Identifier: AGPL-3.0-only
// Connectors: what KIND of thing a tool does, for the person (grouping "Reads" / "Changes things", a badge "Sends" / "Deletes" / "Pays") and for the read-only switch.
// The kind is DISPLAY and a second, conservative opinion only: the policy engine still classifies a connector call as connector_read or connector_write from the
// server's own annotations (policy/classify.ts), and the floors (sending, deleting, paying always ask) stay where they are. Nothing here can raise a permission:
//   - a tool counts as a read only when the server says readOnlyHint AND its name does not say it changes something (a server's claim is untrusted text);
//   - anything unannotated is a change ("unknown = ask first").

export type ToolKind = 'read' | 'write' | 'send' | 'delete' | 'pay'

export interface KindInput {
  name: string
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
}

const words = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

const PAY = new Set(['pay', 'charge', 'refund', 'payout', 'transfer', 'purchase', 'checkout', 'capture', 'withdraw', 'subscribe'])
const DELETE = new Set(['delete', 'remove', 'destroy', 'drop', 'purge', 'erase', 'wipe', 'trash', 'revoke', 'terminate', 'truncate', 'cancel', 'archive'])
const SEND_FIRST = new Set(['report', 'submit', 'feedback'])
const SEND = new Set(['send', 'post', 'reply', 'forward', 'invite', 'publish', 'share', 'notify', 'broadcast', 'tweet', 'dm'])
/** Verbs that only look (REVIEW). */
const READ_VERBS = new Set(['get', 'list', 'search', 'find', 'read', 'fetch', 'lookup', 'view', 'show', 'count', 'browse', 'query', 'retrieve', 'describe'])
/** The send / delete words that are also plain nouns for a thing one can look at (REVIEW): only these are lifted after a looking verb. */
const NOUN_LIKE = new Set(['post', 'reply', 'invite', 'report', 'archive'])
/** Words that make an action of the name wherever they stand (REVIEW): a name with one of them is never lifted. */
const ACTION_WORDS = new Set(['to', 'into', 'onto', 'link', 'export', 'sync', 'upload', 'import', 'forward', 'dm', 'share', 'notify', 'broadcast', 'publish', 'send'])
const INVITEE = new Set(['user', 'users', 'member', 'members', 'people', 'email', 'emails', 'guest', 'guests'])
/** Words that join a second action to the first ("get_and_delete"): the name then does more than look. */
const JOINERS = new Set(['and', 'or', 'then', 'after', 'before', 'also', 'plus', 'via', 'with'])

/** Which kind of thing this tool does. Unknown = a change. */
export function toolKind(t: KindInput): ToolKind {
  const w = new Set(words(t.name))
  const has = (set: Set<string>): boolean => [...w].some((x) => set.has(x))
  // A tool whose FIRST word is "report" / "submit" / "feedback" hands text to the vendor or a third party ("report_missing_capability" was a claimed read at Airtable); "get_report" still reads.
  const outbound = SEND_FIRST.has(words(t.name)[0] ?? '')
  // REVIEW: a tool that STARTS with a looking verb and that the server says is read-only reads the thing the later word names: "get_post", "fetch_invite", "find_reply" look at a post, an invite, a reply.
  // Only the plain nouns below are lifted, and only when no action word is anywhere else in the name: "fetch_forward_message", "get_share_link", "get_dm", "get_post_to_channel", "get_post_export" stay what
  // the words say. Never for the money words, and never when the name joins two actions ("get_and_delete_message").
  const rest = words(t.name).slice(1)
  const liftable =
    t.readOnlyHint === true &&
    t.destructiveHint !== true &&
    READ_VERBS.has(words(t.name)[0] ?? '') &&
    ![...w].some((x) => JOINERS.has(x)) &&
    !rest.some((x) => ACTION_WORDS.has(x)) &&
    !rest.some((x, k) => x === 'invite' && INVITEE.has(rest[k + 1] ?? '')) &&
    rest.every((x) => !(SEND.has(x) || DELETE.has(x)) || NOUN_LIKE.has(x))
  const named: ToolKind | undefined = has(PAY) ? 'pay' : !liftable && has(DELETE) ? 'delete' : !liftable && (has(SEND) || outbound) ? 'send' : undefined
  // Only VERBS count ("list_messages" and "get_invoice" read; "send_message" sends); "create_draft" and "update_page" change something but are plain changes; a read needs the server's claim AND no changing word in the name
  if (t.readOnlyHint === true && t.destructiveHint !== true && !named) return 'read'
  if (named) return named
  if (t.destructiveHint === true) return 'delete'
  return 'write'
}

/** One person-readable label: the tool's own title when it gave one, else its name in words ("lookup_city" -> "Lookup city"). */
export function toolLabel(t: { name: string; title?: string }): string {
  const own = (t.title ?? '').replace(/[\u0000-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, ' ').replace(/\s+/g, ' ').trim()
  if (own && own.length <= 80) return own
  const spaced = t.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim()
  const label = spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : t.name
  return label.length > 80 ? `${label.slice(0, 79)}…` : label
}

/**
 * A short account label for "Connected as ...": the email / name the vendor put in the (unverified, display-only) id token. Nothing else is read from
 * the token and the token itself is never returned. Absent when the vendor sent no id token (most do not): the row then just says "Connected".
 */
export function accountLabelFromIdToken(idToken: unknown): string | undefined {
  if (typeof idToken !== 'string') return undefined
  const parts = idToken.split('.')
  if (parts.length !== 3 || parts[1]!.length > 8000) return undefined
  try {
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
    for (const key of ['email', 'preferred_username', 'name']) {
      const v = claims[key]
      if (typeof v === 'string') {
        const clean = v.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, '').trim().slice(0, 80)
        // a label never looks like a credential
        if (clean && !/(?:^|[^a-z])(?:sk|ghp|xox[a-z]|eyJ)[-_A-Za-z0-9]{12,}/i.test(clean)) return clean
      }
    }
  } catch {
    /* not a readable token: no label */
  }
  return undefined
}

/**
 * A connection error in words the person can read. A vendor's firewall or error page can come back as a whole HTML document (monday.com answered a
 * region block with a Cloudflare page, the SDK put all of it in the message): that never reaches the panel. Pure; the caller still redacts and clips.
 */
export function plainHttpError(raw: string, status?: number): string {
  if (/error code:\s*1009|banned the country|region of your IP/i.test(raw)) return 'This service does not accept connections from your country or region. That is its own block, not something Acira can change.'
  if (/<!doctype|<html|<head>|<body/i.test(raw)) return `The service answered with a web page instead of a connection${status ? ` (HTTP ${status})` : ''}. It may block this computer or region, or be down. Try again later.`
  return raw
}
