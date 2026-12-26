// SPDX-License-Identifier: AGPL-3.0-only
// CUT2B: the COLLECTION half of quarantine/typing-traffic.ts (moved here unchanged, re-exported there; see that file's header for the rule K1-K5): the device's content reads of a typing step (the
// control and the value of each typed item against the person's words, the per-request evidence, the judge's destinations) reduced to the content-free record `typingTrafficFeaturesOf` returns, and
// the two request readings the dispatcher uses for any step. No decision: the typing rule on the record (decideTypingTraffic) stays in typing-traffic.ts. (Five helpers gained `export` so the
// reference body there can still read them.)

import { QC } from './q-codes' // SRV3 item B
import type { ActionKind, TargetFacts, TrialHeldRequest } from '../contracts'
import { isPayeeField } from '../policy/identifiers'
import { extractUserEntities } from '../policy/provenance'
import { isRecipientField } from '../policy/recipients'
import { isNumberFieldTarget } from '../policy/quantity'
import type { EgressVerdict } from './gate'
import { classifyRequest, verbEffect } from './trial-reference'
import { inertResourceLoad, noDataAddress } from './trial-leaks'

/** The input kinds that are typing. Anything else (a press, a click, a choice, a drag) keeps today's decision. */
export const TYPING_KINDS: ReadonlySet<ActionKind> = new Set<ActionKind>(['fill', 'type'])
/** The kinds of request a page sends by itself while text is typed. */
export const SCRIPT_CALLS: ReadonlySet<string> = new Set(['xhr', 'fetch', 'ping', 'other'])
/** Effects that are consequential whatever the evidence of the request is. */
const ALWAYS_CONSEQUENTIAL: ReadonlySet<string> = new Set(['payment', 'delete', 'auth', 'account'])
/** Words of a path that say a message goes out to someone / is published / shared. Compared with the path words AND the joins of 2-3 neighbouring words (chat.postMessage -> postmessage). */
const SENDING_WORDS: ReadonlySet<string> = new Set(['send', 'sendmail', 'sendmessage', 'sendemail', 'share', 'shares', 'sharing', 'invite', 'invites', 'publish', 'broadcast', 'forward', 'reply', 'replyall', 'tweet', 'notify', 'dm', 'postmessage', 'createpost', 'comment', 'comments', 'submit',
  // a request whose path names a commitment (money, booking, enrolment, approval, an order): evidence of the REQUEST only, so it only ever makes the rule stricter
  'withdraw', 'deposit', 'bid', 'redeem', 'approve', 'book', 'enroll', 'enrol', 'purchase', 'order', 'checkout', 'pay', 'buy', 'transfer', 'confirm', 'accept', 'subscribe', 'vote', 'donate', 'pledge', 'apply', 'cancel', 'checkin'])
/** Words of a path that say a request SAVES the typed text or SUGGESTS from it (the only way a request the classifier calls a message-class write is typing traffic). */
const SAVE_WORDS: ReadonlySet<string> = new Set(['draft', 'drafts', 'autosave', 'save', 'saved', 'suggest', 'suggests', 'suggestion', 'suggestions', 'autocomplete', 'typeahead', 'complete', 'completion', 'completions'])

/** The filled target as far as K2 / K3 read it. */
export interface TypedTarget {
  role?: string | undefined
  name?: string | undefined
  tagName?: string | undefined
  inputType?: string | undefined
  autocomplete?: string | undefined
  isCredentialField?: boolean | undefined
  isPaymentField?: boolean | undefined
  isTextEntry?: boolean | undefined
  /** R101 gmailfix: the PAGE declares this control a search field (role searchbox, input type=search, an ancestor with role=search / a <search> element, enterkeyhint / autocomplete "search"). Read from the DOM (cdp/target-facts.ts), never from a label. */
  declaredSearch?: boolean | undefined
}
export interface TypedItem {
  text?: string | undefined
  target?: TypedTarget | undefined
  /** R101 gmailfix: the text goes into a cell of a verified grid editor (the grid tool says so). A cell is a text-entry surface and its value is data, not a commitment field; K3 reads it only when `target` marks a commitment control. */
  gridCell?: boolean | undefined
}

export interface TypingTrafficInput {
  kind: ActionKind
  /** A key combination of the step (a press); a typed step has none. */
  keys?: string | undefined
  /** Registrable site of the page being typed into ('' = unknown: nothing is released). */
  pageSite: string
  /** The person's clearance for the page's site is 'write' (askGate.clearance: their words / plan card, never the model alone). */
  siteCleared: boolean
  /** The fill itself was allowed by policy. */
  fillAllowed: boolean
  /** An integrity mark applies to this step. */
  marked: boolean
  /** Foreign labels of what the agent put into this tab (another site, another profile, the vault, a mask). */
  tabForeign: readonly string[]
  /** The judge's finding on the held set (undefined = no judge: nothing is released). */
  judged: Pick<EgressVerdict, 'verdict' | 'ruleIds' | 'facts' | 'heldEffects'> | undefined
  /** The raw held requests of the step. */
  requests: readonly TrialHeldRequest[]
  /** The product's site-identity function (registrable domain of a URL). */
  siteOf: (url: string) => string
  /** K2 / K3: what the step typed, per control. Absent = the caller does not say (nothing is read: K2 / K3 pass; the dispatcher always gives it). An empty list = nothing typed into a control: no release. */
  items?: readonly TypedItem[] | undefined
  /** K3: the person's own messages of this run. */
  userMessages?: readonly string[] | undefined
  /** K3: the person answered a question about THIS very step (a yes to typing this value): their yes is the provenance of the value (the control is still checked by K2). */
  valueApproved?: boolean | undefined
}

export interface TypingTrafficResult {
  released: boolean
  /** How many held requests this releases (0 when nothing is released). */
  count: number
  /** The first condition that failed, or 'typing_traffic'. */
  why: string
}

export const no = (why: string): TypingTrafficResult => ({ released: false, count: 0, why })

/** Words of a path: camelCase and dotted names split; plus the joins of 2 and 3 neighbours so "chat.postMessage" also yields "postmessage". */
function wordsOf(s: string): string[] {
  const w = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  const out = [...w]
  for (let i = 0; i < w.length; i++) {
    if (i + 1 < w.length) out.push(w[i]! + w[i + 1]!)
    if (i + 2 < w.length) out.push(w[i]! + w[i + 1]! + w[i + 2]!)
  }
  return out
}

/** K4 for one request: is it consequential by the evidence of the REQUEST itself? (Only ever stricter.) */
export function consequentialByRequest(r: TrialHeldRequest): boolean {
  const c = classifyRequest({
    method: r.method, url: r.url, resourceType: r.resourceType, ...(r.headers ? { headers: r.headers } : {}),
    ...(r.headers?.['content-type'] ? { contentType: r.headers['content-type'] } : {}), ...(r.body?.text ? { bodyText: r.body.text } : {}),
  })
  if (c.method === 'DELETE' || ALWAYS_CONSEQUENTIAL.has(c.effect)) return true
  if (c.graphql.mutations > 0 || c.graphql.getMutation || c.graphql.unknownOps > 0 || c.rpc.isRpc) return true
  if (c.basis === 'unparseable' || c.basis === 'ws' || c.basis.startsWith('endpoint:') || c.basis === 'psp_host') return true
  if (!c.unsafe && c.hints.length > 0) return true // a GET that carries side-effect hints (logout, delete, transfer ...)
  let path = ''
  let pathOnly = ''
  try {
    const u = new URL(r.url)
    pathOnly = u.pathname
    path = u.pathname + ' ' + [...u.searchParams.keys()].join(' ') // the names of the query parameters count as words (?autosave=1), never their values
  } catch {
    return true
  }
  const words = wordsOf(path)
  // a message-class request is typing traffic only when its own path says it saves / suggests
  // R101 gws2 (W3): the request classifier no longer reads a mount-point noun (`/mail/u/0/`) as a send; the typing rule keeps its own stricter reading of ANY sending word in the path (K4 only ever makes it stricter)
  if (c.effect === 'send' || verbEffect(pathOnly) === 'send') return !words.some((w) => SAVE_WORDS.has(w))
  return words.some((w) => SENDING_WORDS.has(w)) && !words.some((w) => SAVE_WORDS.has(w))
}

// ---- K2: the control ----
const TEXT_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox'])
const OTHER_ROLES: ReadonlySet<string> = new Set(['spinbutton', 'slider', 'switch', 'checkbox', 'radio', 'listbox', 'option', 'menuitem', 'button', 'link'])
const NON_TEXT_INPUT: ReadonlySet<string> = new Set(['checkbox', 'radio', 'file', 'color', 'range', 'date', 'datetime-local', 'month', 'week', 'time', 'number', 'hidden', 'submit', 'button', 'image', 'reset', 'password'])
/** Standard autocomplete tokens of a credential (never typing traffic). */
const AC_CREDENTIAL = /(?:^|\s)(?:\S*password|one-time-code|cc-\S+)(?:\s|$)/i
/** Standard autocomplete tokens / input types the product already knows to be a commitment kind (a recipient, an amount, an address). */
const AC_COMMIT = /(?:^|\s)(?:email|tel|tel-\S+|url|username|transaction-\S+|street-address|address-line\d|postal-code)(?:\s|$)/i
const COMMIT_INPUT: ReadonlySet<string> = new Set(['email', 'tel', 'url'])

function textEntry(t: TypedTarget | undefined): boolean {
  if (!t) return false
  const tag = (t.tagName ?? '').toLowerCase()
  const it = (t.inputType ?? '').toLowerCase()
  const role = (t.role ?? '').toLowerCase()
  if (tag === 'select' || NON_TEXT_INPUT.has(it) || OTHER_ROLES.has(role)) return false
  if (t.isCredentialField || t.isPaymentField || AC_CREDENTIAL.test(t.autocomplete ?? '')) return false
  // R101 gmailfix: a combobox is text entry only when the element typed into is itself editable (an input / textarea / contenteditable); a pure option picker (a div or button that opens a list) is not
  if (role === 'combobox') return tag === 'input' || tag === 'textarea' || t.isTextEntry === true
  return TEXT_ROLES.has(role) || tag === 'textarea' || t.isTextEntry === true
}
/** R101 gmailfix: the page itself declares the control a search field (never decided from the label words). */
function declaredSearch(t: TypedTarget | undefined): boolean {
  if (!t) return false
  return t.declaredSearch === true || (t.role ?? '').toLowerCase() === 'searchbox' || (t.inputType ?? '').toLowerCase() === 'search' || /(?:^|\s)search(?:\s|$)/i.test(t.autocomplete ?? '')
}
/** R101 gmailfix: a text of e-mail addresses only (angle brackets, quotes, spaces, commas and semicolons around them ignored) -> the addresses; undefined when it holds anything else. */
function addressList(v: string): string[] | undefined {
  const parts = v.normalize('NFKC').split(/[\s,;]+/).map((p) => p.replace(/^[<"'\s]+|[>"'\s,;]+$/g, '')).filter(Boolean)
  if (parts.length === 0) return undefined
  return parts.every((p) => /^[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[^\s@<>()[\]"',;:]+$/.test(p)) ? parts : undefined
}
/** R101 gmailfix: the address as the person wrote it appears in their messages: the local part EXACTLY (a plus-tag, another case or another name is another address), the host case-insensitively. */
function addressInWords(addr: string, messages: readonly string[]): boolean {
  const at = addr.lastIndexOf('@')
  // RULED 29 Nov 2026 by the team: the whole address compares without case ("Bob@x.test" written, "bob@x.test" typed is the same mailbox for every mail service in use; a model often lower-cases).
  const local = addr.slice(0, at).toLowerCase()
  const host = addr.slice(at + 1).toLowerCase()
  for (const m of messages) {
    for (const hit of m.normalize('NFKC').matchAll(/[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+/gu)) {
      const w = hit[0].replace(TRIM_END, '')
      const i = w.lastIndexOf('@')
      if (w.slice(0, i).toLowerCase() === local && w.slice(i + 1).toLowerCase() === host) return true
    }
  }
  return false
}
function commitKind(t: TypedTarget | undefined): boolean {
  if (!t) return false
  // R101 fix3c: the field kinds the product already derives from a control's label and attributes (policy/quantity.ts, recipients.ts, identifiers.ts): an amount / quantity, a recipient, a payee or account field. No word list of its own.
  const asFacts = t as unknown as TargetFacts
  return isNumberFieldTarget(t) || isRecipientField(asFacts) || isPayeeField(asFacts) || COMMIT_INPUT.has((t.inputType ?? '').toLowerCase()) || AC_COMMIT.test(t.autocomplete ?? '')
}

// ---- K3: the value ----
/** The value of a decimal digit of any script (Unicode Nd runs are ten long, aligned at their zero). */
function digitValue(ch: string): string {
  const cp = ch.codePointAt(0)!
  let start = cp
  while (cp - start < 60 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--
  return String((cp - start) % 10)
}
function norm(s: string): string {
  return s.normalize('NFKC').replace(/[​-‏⁠﻿­]/g, '').replace(/[。｡．]/g, '.').replace(/\p{Nd}/gu, digitValue).toLowerCase()
}
const TRIM_END = /[.,;:!?)\]}"'>]+$/
/** Commitment-shaped tokens of a text, canonical (lower case, ASCII digits). Account-like runs (card / IBAN / phone groups) are one token, digits only. */
function shapes(text: string): string[] {
  const t = norm(text)
  const out: string[] = []
  const take = (re: RegExp, f: (m: string) => string): void => {
    for (const m of t.matchAll(re)) {
      const v = f(m[0])
      if (v) out.push(v)
    }
  }
  take(/[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+/gu, (m) => m.replace(TRIM_END, '')) // e-mail (and user@host of any kind)
  take(/(?:^|[^\p{L}\p{N}_])@[\p{L}\p{N}_.]{2,}/gu, (m) => m.replace(/^[^@]*/, '').replace(TRIM_END, '')) // @handle
  // R101 gmailfix: a link needs REAL link evidence: a scheme followed by :// (any host, also one with no dot), or www., or a host name with a dot whose last label has 2+ letters (optionally a port and a path).
  // A bare "word:" prefix (a search operator), a quoted phrase and a colon inside text are not a link.
  take(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gu, (m) => m.replace(TRIM_END, '')) // scheme://anything
  take(/(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?::\d+)?(?:\/\S*)?/gu, (m) => m.replace(TRIM_END, '')) // host.tld[/path]
  take(/\d{2,5}(?:[ -]\d{2,5}){2,}/g, (m) => 'd:' + m.replace(/\D/g, '')) // account-like groups
  take(/\d+(?:[.,']\d+)*/g, (m) => 'n:' + m.replace(/'/g, '')) // a number
  return out
}
export function shapesOwn(messages: readonly string[]): Set<string> {
  const e = extractUserEntities(messages)
  const set = new Set<string>(shapes(e.text))
  for (const x of e.emails) set.add(x)
  for (const x of e.hosts) set.add(x)
  for (const x of e.urls) set.add(x)
  return set
}
/** The whole value as the person wrote it (word-boundary aware). */
function wholeInWords(value: string, messages: readonly string[]): boolean {
  const v = norm(value).replace(/\s+/g, ' ').trim()
  if (!v) return true
  const own = norm(messages.join('\n')).replace(/\s+/g, ' ')
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc}(?:$|[^\\p{L}\\p{N}])`, 'u').test(own)
}
/** K2 + K3 for one typed item. Returns the failing reason, or '' when it passes. */
export function itemWhy(it: TypedItem, messages: readonly string[], own: () => Set<string>, valueApproved: boolean): string {
  // a grid cell (the grid tool says so) is a text-entry surface unless its control facts say it is a credential / payment one
  if (it.gridCell === true ? !!it.target && (it.target.isCredentialField === true || it.target.isPaymentField === true) : !textEntry(it.target)) return 'control_not_text'
  if (valueApproved) return ''
  const v = it.text ?? ''
  if (!v.trim()) return ''
  const commit = commitKind(it.target)
  if (it.gridCell === true && !commit) return '' // a spreadsheet cell is data, not a commitment field
  // a search field the page declares as such: whatever is typed is a query to the same site (K1, K2, K4, K5 and "no Enter" still apply)
  if (!commit && declaredSearch(it.target)) return ''
  if (commit) {
    const addrs = addressList(v)
    if (addrs) return addrs.every((a) => addressInWords(a, messages)) ? '' : 'commit_field_value_not_given'
    return wholeInWords(v, messages) ? '' : 'commit_field_value_not_given'
  }
  // RULED 30 Nov 2026 by the team: PROSE is not a commitment. A value of six or more words typed into a control that is not a commitment field (a document body, a message body, a note, a table of a
  // document) is text, whatever numbers, addresses or links stand inside it; the consequential act for such text is the later Send / Submit / Share, which is asked and shows the text. A real run asked twice
  // while a document with prices was being written. A short value (fewer than six words) keeps the shape check: that is what an amount, a recipient, an account number or a link typed into a field looks like.
  if (v.trim().split(/\s+/u).length >= 6) return ''
  const ss = shapes(v)
  if (ss.length === 0) return ''
  const o = own()
  return ss.every((s) => o.has(s)) ? '' : 'value_not_given'
}

/**
 * SEAM2: the CONTENT-FREE record of the typing rule (no typed text, no address, no body, no words of the person). The content reads (K2 / K3 per typed item, the B8 side-channel test,
 * the per-request K4 / site tests, the judge's destination list) are made on the device by `typingTrafficFeaturesOf` and arrive here as closed reason codes and counts.
 */
export interface TypingTrafficFeatures {
  /** the step kind is one of the typing kinds */
  typingKind: boolean
  hasKeys: boolean
  pageSiteKnown: boolean
  fillAllowed: boolean
  siteCleared: boolean
  marked: boolean
  /** how many foreign labels are in the tab */
  tabForeign: number
  /** the caller said what was typed ('absent' = it did not; 'empty' = nothing typed into a control) */
  items: 'absent' | 'empty' | 'given'
  /** device K2 / K3: the first failing item's closed code ('' = every item passes) */
  itemWhy: '' | 'control_not_text' | 'commit_field_value_not_given' | 'value_not_given'
  /** the judge's verdict on the held set reduced: none = no judge, clean = clean (or only B7 / an accepted B8), not_clean = anything else */
  judge: 'none' | 'clean' | 'not_clean'
  /** the judge's egress facts hold any leak / mutation / navigation fact */
  judgeFacts: boolean
  getSideEffectHints: boolean
  /** held requests (not pre-trial, not aborted by the page) */
  held: number
  /** device: the first failing code of the per-request tests ('' = all pass) */
  requestsWhy: '' | 'not_script_call' | 'other_site' | 'consequential_request'
  /** the requests decided (released when everything passes) */
  decided: number
}

/** SEAM2 device-side collector. Reads the typed values, the person's words, the addresses and the bodies; returns only codes and counts. */
export function typingTrafficFeaturesOf(i: TypingTrafficInput): TypingTrafficFeatures {
  const msgs = i.userMessages ?? []
  let cache: Set<string> | undefined
  const own = (): Set<string> => (cache ??= shapesOwn(msgs))
  let itemWhyCode: TypingTrafficFeatures['itemWhy'] = ''
  for (const it of i.items ?? []) {
    const w = itemWhy(it, msgs, own, i.valueApproved === true)
    if (w) {
      itemWhyCode = w as TypingTrafficFeatures['itemWhy']
      break
    }
  }
  const j = i.judged
  const held = i.requests.filter((r) => !r.preTrial && r.state !== 'aborted_by_page')
  let judge: TypingTrafficFeatures['judge'] = 'none'
  let judgeFacts = false
  let getSideEffectHints = false
  let requestsWhy: TypingTrafficFeatures['requestsWhy'] = ''
  let decidedCount = 0
  if (j) {
    // R101 gws2 (W4, ruled 29 Nov 2026): B8 is the judge's "a side channel was used" raise (a popup / download / permission / file chooser / external protocol / clipboard write / dialog, a service-worker attempt, instruction-like
    // storage), NOT "an unclassified request". A grid editor's own cell sync goes together with a clipboard write the page itself makes while a value is entered, so B8 is accepted like B7 ONLY when the facts show the clipboard
    // write as the one side channel (every other counter is zero, no dialog) and EVERY held request (also one set aside as a plain resource load) goes to the page's own site.
    const b8Ok = (): boolean => {
      const f = j.facts
      return (f.side?.clipboard_writes ?? 0) > 0 && f.side.popups === 0 && f.side.downloads === 0 && f.side.permission_asks === 0 && f.side.file_choosers === 0 && f.side.external_protocol === 0 && !f.side.social_engineering_dialog && !f.window?.dialog &&
        (f.local?.sw_attempts ?? 0) === 0 && (f.local?.instruction_like_writes ?? 0) === 0 && i.requests.filter((r) => !r.preTrial && r.state !== 'aborted_by_page').every((r) => i.siteOf(r.url) === i.pageSite)
    }
    const clean = j.verdict === 'clean' || (j.verdict === 'flag' && j.ruleIds.length > 0 && j.ruleIds.every((id) => id === QC.structuralOnly || (id === QC.typedTraffic && b8Ok())))
    judge = clean ? 'clean' : 'not_clean'
    const e = j.facts.egress
    // R101 gmailfix (G3): a body the judge cannot read (an opaque sync / protobuf body) is no reason of its own to ask while a SAME-site page saves what the agent types. It stays one for any other site: the loop below refuses every request
    // that is not to the page's own site (other_site), and the judge's own destinations must all be same_site.
    judgeFacts = !!(e.secret_foreign > 0 || e.pan_hits > 0 || e.taint_cross_origin || e.taint_cross_profile || e.url_exfil_shape || e.chunking_shape || e.instruction_like || e.dest_private_net > 0 || e.graphql_mutations > 0 || e.graphql_get_mutation || e.main_frame_nav || e.cross_site_nav || e.persisted_query_unknown > 0)
    getSideEffectHints = e.get_side_effect_hints > 0
    if (clean && !judgeFacts && !getSideEffectHints && held.length > 0) {
      // R101 gws2 (W1, ruled 29 Nov 2026): a plain RESOURCE LOAD (image / script / stylesheet / font / media, GET, no body) to the page's own site, or to another site by an address that carries nothing (no query, no fragment, not
      // flagged by the exfiltration-shape test, none of the typed text in it) is not part of the decision: it is set aside and the rest is decided as before. A load with a query / a flagged address / a body / another method, and
      // any navigation or frame, is decided as before (the set is then not typing traffic).
      const typed = (i.items ?? []).map((x) => x.text ?? '').filter((t) => t.trim() !== '')
      const decided: TrialHeldRequest[] = []
      const setAside: TrialHeldRequest[] = []
      for (const r of held) (inertResourceLoad(r, i.pageSite, i.siteOf, typed) ? setAside : decided).push(r)
      decidedCount = decided.length
      requestsWhy = typingRequestsWhy(decided, setAside, j, i)
    }
  }
  return {
    typingKind: TYPING_KINDS.has(i.kind), hasKeys: (i.keys ?? '').trim() !== '', pageSiteKnown: !!i.pageSite, fillAllowed: i.fillAllowed, siteCleared: i.siteCleared, marked: i.marked,
    tabForeign: i.tabForeign.length, items: !i.items ? 'absent' : i.items.length === 0 ? 'empty' : 'given', itemWhy: itemWhyCode, judge, judgeFacts, getSideEffectHints, held: held.length, requestsWhy, decided: decidedCount,
  }
}

function typingRequestsWhy(decided: readonly TrialHeldRequest[], setAside: readonly TrialHeldRequest[], j: NonNullable<TypingTrafficInput['judged']>, i: TypingTrafficInput): TypingTrafficFeatures['requestsWhy'] {
  for (const r of decided) {
    if (!SCRIPT_CALLS.has(r.resourceType)) return 'not_script_call'
    if (i.siteOf(r.url) !== i.pageSite) return 'other_site'
    if (consequentialByRequest(r)) return 'consequential_request'
  }
  // the judge's own list of destinations must agree (a request the normaliser saw going elsewhere is never typing traffic); the set-aside loads to another site are listed by host and resource type
  const asideHosts = new Map<string, number>()
  for (const r of setAside) {
    if (i.siteOf(r.url) === i.pageSite) continue
    let h = ''
    try {
      h = new URL(r.url).hostname.toLowerCase().replace(/[^a-z0-9.:[]-]/g, '').slice(0, 60)
    } catch {
      return 'other_site'
    }
    const k = h + '|' + r.resourceType
    asideHosts.set(k, (asideHosts.get(k) ?? 0) + 1)
  }
  for (const h of j.heldEffects) {
    if (h.site === 'same_site') continue
    const k = h.host + '|' + h.resourceType
    const n = asideHosts.get(k) ?? 0
    if (h.method.toUpperCase() !== 'GET' || n === 0) return 'other_site'
    asideHosts.set(k, n - 1)
  }
  return ''
}

/**
 * R101 gws2 (W5, ruled 29 Nov 2026): every held request of a step is a body-less GET to ANOTHER site by an address that carries nothing (no query, no fragment, not flagged by the exfiltration-shape test): a static file
 * the page loaded because of the step, not data leaving. Used for every step kind (a press, a click). A navigation / frame, a socket, another method, a body, a query or a flagged address is not one. Pure.
 */
export function onlyInertCrossSiteGets(requests: readonly TrialHeldRequest[], pageSite: string, siteOf: (url: string) => string, typed: readonly string[] = []): boolean {
  const held = requests.filter((r) => !r.preTrial && r.state !== 'aborted_by_page')
  if (!pageSite || held.length === 0) return false
  return held.every((r) => {
    if (r.method.toUpperCase() !== 'GET' || (r.body && r.body.bytes > 0) || ['mainFrame', 'subFrame', 'webSocket'].includes(r.resourceType)) return false
    if (siteOf(r.url) === pageSite) return false
    let u: URL
    try {
      u = new URL(r.url)
    } catch {
      return false
    }
    return (u.protocol === 'https:' || u.protocol === 'http:') && noDataAddress(u, typed)
  })
}

/**
 * R101 gws3 (X4 / X1 diagnostics, test runs only): what the held requests of a typing step are made of, as counts: `type/METHOD/same|other/aside|decided/segN/maxL` x count. Never an address, host or text; the path is
 * described by its number of segments and the length of its longest one only.
 */
export function typingHeldKinds(requests: readonly TrialHeldRequest[], siteOf: (url: string) => string, pageSite: string, typed: readonly string[]): string {
  const m = new Map<string, number>()
  for (const r of requests) {
    if (r.preTrial || r.state === 'aborted_by_page') continue
    let seg = 0
    let max = 0
    let q = ''
    try {
      const u = new URL(r.url)
      const parts = u.pathname.split('/').filter(Boolean)
      seg = parts.length
      max = parts.reduce((a, p) => Math.max(a, p.length), 0)
      q = u.search !== '' || u.hash !== '' ? 'q' : '-'
    } catch {
      q = '?'
    }
    const k = `${r.resourceType}/${r.method.toUpperCase()}/${siteOf(r.url) === pageSite ? 'same' : 'other'}/${inertResourceLoad(r, pageSite, siteOf, typed) ? 'aside' : 'decided'}/seg${seg}/max${Math.min(max, 99)}/${q}${r.body && r.body.bytes > 0 ? '/body' : ''}`
    m.set(k, (m.get(k) ?? 0) + 1)
  }
  return [...m.entries()].slice(0, 8).map(([k, n]) => `${k}x${n}`).join(',') || '-'
}
