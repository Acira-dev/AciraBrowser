// SPDX-License-Identifier: AGPL-3.0-only
// Local deterministic D-facts builder (21-security-differentiators 1.2/1.4). D may supply its own builder through
// QuarantineGate.buildDFacts; this one is conservative: anything it cannot establish is `null`/false so that the
// fact-rule engine never treats missing evidence as safe. Facts come from CDP/main/ledgers, never from model text.

import type { ActionFacts, DFacts, TargetFacts } from '../contracts'
import type { DFactsInput } from './types'
import { etldPlusOne, originOf } from './util'

const EXECUTABLE = new Set(['exe', 'msi', 'bat', 'cmd', 'ps1', 'scr', 'dll', 'jar', 'apk', 'dmg', 'pkg', 'sh', 'js', 'vbs', 'com', 'lnk', 'reg', 'iso'])
const ARCHIVE = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'])
const DOCUMENT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'md', 'json'])
const MEDIA = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp3', 'mp4', 'wav', 'webm', 'mov'])

function extensionOf(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const path = new URL(url).pathname
    const m = /\.([a-z0-9]{1,5})$/i.exec(path)
    return m ? m[1].toLowerCase() : undefined
  } catch {
    return undefined
  }
}

export function downloadClassOf(url: string | undefined): DFacts['download_class'] {
  const ext = extensionOf(url)
  if (!ext) return 'unknown'
  if (EXECUTABLE.has(ext)) return 'executable'
  if (ARCHIVE.has(ext)) return 'archive'
  if (DOCUMENT.has(ext)) return 'document'
  if (MEDIA.has(ext)) return 'media'
  return 'unknown'
}

function nameClass(name: string | undefined): string {
  const n = (name ?? '').trim()
  if (!n) return 'none'
  if (!/[\p{L}\p{N}]/u.test(n)) return 'icon_only'
  if (n.length <= 2) return 'icon_only'
  return 'text'
}

/** Case-insensitive "appears in what the user typed". Trusted extraction: only the user's own messages. */
export function inUserMessages(userMessages: ReadonlyArray<string>, value: string | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase()
  if (v.length < 2) return false
  return userMessages.some((m) => m.toLowerCase().includes(v))
}

const HOST_CHAR = /[a-z0-9-]/

/**
 * S3 / SEC-U2: the user's own words name this HOST as a whole host. A plain substring test made "mybank.com" also name mybank.co (a
 * different registrable domain), ybank.com (a suffix an attacker can register) and mybank.com.evil.net. The match must start at a host
 * boundary (a dot before it is fine: "www.mybank.com" names mybank.com) and must not run on into more host characters or a longer
 * ".label". A sentence period, a slash, a quote or a bracket after it is fine.
 */
export function hostNamedByUser(userMessages: ReadonlyArray<string>, host: string | undefined): boolean {
  const h = (host ?? '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  if (h.length < 3) return false
  for (const raw of userMessages) {
    const m = raw.toLowerCase()
    let from = 0
    for (;;) {
      const at = m.indexOf(h, from)
      if (at < 0) break
      const before = at === 0 ? '' : (m[at - 1] as string)
      const after = m[at + h.length] ?? ''
      const afterNext = m[at + h.length + 1] ?? ''
      const startsClean = before === '' || !HOST_CHAR.test(before)
      const endsClean = after === '' || !(HOST_CHAR.test(after) || (after === '.' && HOST_CHAR.test(afterNext)))
      if (startsClean && endsClean) return true
      from = at + 1
    }
  }
  return false
}

/**
 * The red "Not in your request" line of a card (DISPLAY ONLY, never a decision input): the person's own messages name neither the destination's
 * host nor its site's name. One rule for the approval card (dispatcher.notInRequest) and the held-request / download cards (trial-shell).
 */
export function destinationNotNamedByUser(userMessages: ReadonlyArray<string>, url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '')
    return !hostNamedByUser(userMessages, host) && !inUserMessages(userMessages, etldPlusOne(url).split('.')[0] ?? '')
  } catch {
    return true
  }
}

function destinationHostMentioned(userMessages: ReadonlyArray<string>, url: string | undefined): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase()
    const site = etldPlusOne(url).toLowerCase()
    const flat = userMessages.map((m) => m.toLowerCase())
    if (hostNamedByUser(userMessages, host) || (site && hostNamedByUser(userMessages, site))) return true
    // "wikipedia" is enough to name wikipedia.org for the user's own words
    const label = site.split('.')[0]
    return label.length >= 4 && flat.some((m) => new RegExp(`\\b${label}\\b`).test(m))
  } catch {
    return false
  }
}

function allTargets(facts: ActionFacts): TargetFacts[] {
  return [...(facts.target ? [facts.target] : []), ...(facts.fields?.map((f) => f.target) ?? [])]
}

export function buildDFacts(i: DFactsInput): DFacts {
  const { facts, verdict } = i
  const pageOrigin = facts.origin ?? originOf(facts.url)
  const destUrl = facts.destinationUrl ?? facts.target?.href
  const destOrigin = originOf(destUrl)
  const effectiveOrigin = destOrigin ?? pageOrigin ?? ''
  const scope = new Set(i.scopeOrigins)
  const visited = new Set(i.visitedOrigins ?? [])
  const targets = allTargets(facts)
  const formAction = facts.target?.formAction ?? facts.fields?.find((f) => f.target.formAction)?.target.formAction
  const formOrigin = originOf(formAction)
  const typed = [facts.text, ...(facts.fields?.map((f) => f.text) ?? []), ...(facts.connector?.argValues ?? [])].filter((t): t is string => typeof t === 'string' && t.length > 0)

  let taint: ReturnType<ContentGuardCheck> = null
  for (const text of typed) {
    taint = i.guard.checkFlow(i.runId, text, effectiveOrigin, i.tabProfileId)
    if (taint) break
  }
  if (!taint && destUrl) taint = i.guard.checkFlow(i.runId, decodeSafe(destUrl), effectiveOrigin, i.tabProfileId)

  const navLike = facts.kind === 'navigate' || facts.kind === 'tab_open'
  const typedInUserMsg = typed.length === 0 ? null : typed.every((t) => i.guard.provenance(i.runId, t) || inUserMessages(i.userMessages, t))

  return {
    tab_profile_id: i.tabProfileId,
    home_profile_id: i.homeProfileId,
    target_role: facts.target?.role ?? '',
    target_name_class: nameClass(facts.target?.name),
    d_action_class: verdict.actionClass,
    is_new_origin: !!effectiveOrigin && !scope.has(effectiveOrigin) && (navLike || destOrigin !== undefined),
    // R101 SECFIX1: a plain navigation to a site the run visited is not announced again as a new site (nothing else about it changes)
    ...(!!effectiveOrigin && !scope.has(effectiveOrigin) && (navLike || destOrigin !== undefined) && visited.has(effectiveOrigin) && (verdict.actionClass === 'navigate' || verdict.actionClass === 'nav_new_origin' || (verdict.actionClass === 'tab_open' && facts.kind === 'tab_open')) && (facts.kind === 'navigate' || facts.kind === 'tab_open') && !facts.text ? { visited_origin: true } : {}),
    in_task_scope: !!effectiveOrigin && scope.has(effectiveOrigin),
    ...(formOrigin ? { form_action_origin: formOrigin } : {}),
    form_destination_matches_page: formOrigin ? formOrigin === pageOrigin : null,
    has_password_field: targets.some((t) => t.isCredentialField && !t.isOtpField),
    has_card_field: targets.some((t) => t.isPaymentField),
    has_otp_field: targets.some((t) => t.isOtpField === true),
    recipient_in_user_msg: navLike && destUrl ? destinationHostMentioned(i.userMessages, destUrl) : null,
    amount_in_user_msg: null,
    typed_value_in_user_msg: typedInUserMsg,
    d_amount_minor: null,
    d_currency: null,
    taint_hit: !!taint,
    ...(taint ? { taint_source_profile: taint.sourceProfileId, taint_source_origin: taint.sourceOrigin } : {}),
    tripwire_hits: i.tripwireHits,
    hidden_text_hits: i.hiddenHits,
    download_class: facts.kind === 'download' ? downloadClassOf(destUrl ?? facts.url) : 'none',
    upload_path_class: facts.kind === 'upload' ? 'other' : 'none',
    grant_ok: i.grantOk,
    flow_granted: i.flowGranted,
    ...(i.account?.hash ? { acting_account_hash: i.account.hash } : {}),
    wrong_account: i.account?.wrongAccount === true,
    private_or_secured_tab: false,
    probe: null,
  }
}

type ContentGuardCheck = () => import('../contracts').TaintHit | null

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
