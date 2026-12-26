// SPDX-License-Identifier: AGPL-3.0-only
// SORT1 (RULED 15 Dec 2026, the team; real app live46, REAL37 block B: changing a product list's sort from "Best Selling" to "Lowest Price" raised "Submit a form", why f9.coverage_gap).
//
// WHAT HAPPENED. The select ran under the trial's hold. The page answered with ONE request: a top-level GET to its own site, no body (the list, sorted). A held top-level navigation wedges the old document: the
// page's local storage cannot be read while it is held (desktop/agent/quarantine-trial.cjs, trial-state.cjs: `main_frame_wedged`, `state_storage_unavailable`, `storage_diff_timed_out`). The device names that
// honestly as an incomplete observation (F9), the judge raises the coverage gap, and the step was asked. Every held top-level navigation of a choice is asked that way, however plain it is.
//
// THE NARROW CASE. Choosing one of the OPTIONS THE PAGE OFFERS in a native `<select>` (nothing typed, nothing the agent wrote), on a control that is not personal data / a secret / a quantity / a named commitment, on a tab that
// holds no free text of the agent's, where the ONLY thing the step held is one body-less top-level GET to the SAME ORIGIN, and the observation is complete in every other respect (full HTTP coverage, no open channel, WebRTC
// blocked, attached, the window went quiet, no dialog, no side attempt, nothing written that the device could read): the one unreadable thing is the old document's local storage. For that case, and only that case,
// the device does not report that one unreadable thing as an incomplete observation: the judge then decides the rest exactly as it always does (a flag of any other kind, a secret, a new site, a cookie that changed ...
// asks or blocks as before), and the guard's own second check (trial.ts `decide`) reads the same facts.
//
// WHAT STAYS A QUESTION (each one is a test): a POST or any other method, another site or another origin, a body, a second held request of any kind, a typed value / a fill / a key / a check box / a custom
// (non-native) list, an input with a suggestion list, a field of personal data (an autocomplete token, a card, a password, a code), a quantity, a control with a named commitment (send, buy, delete, account ...),
// a tab the agent typed into (other than the person's own search words), any other coverage fault (a socket, a detach, a partial HTTP view, an unreadable service-worker list, a window that never went quiet),
// and any change the device could read that is not a small write of the page's OWN first-party cookie or storage key (SORT2 below).
//
// SORT2 (RULED 15 Dec 2026, the team; REAL38 tv2): a page that writes its own first-party cookie / storage key while it reacts to a list choice is normal on nearly every shop (the engine already lets it pass for
// a plain link click or a search: x.trial_inert, quarantine/fact-view.ts, tolerates same-site cookie and DOM-storage writes and asks only for a database, a cache, a file, a worker, a third-party write or an
// instruction-like value). The case therefore also holds when the device could read such a write, no wider: cookies / local / session keys only, each of the page's own site, a set / update (never a removal),
// small (at most STORAGE_MAX_BYTES each, STORAGE_MAX_ENTRIES together), and with no name that says consent / login / session / security. The device sends sizes and names, never values; the value of such a write cannot
// hold text of the agent's or from elsewhere because the tab holds none (tabClear) and the step typed none. A database, cache, file, worker or history entry, a foreign-site write, a removal, a large one or a
// sensitive name keeps its question. The judge still sees every one of these entries (only the wedge gaps are taken out).
//
// Pure. No list that grants a pass: no site, vendor, word or label list lets anything through. The one list here (sensitiveStateName, SORT2) can only ADD a question: it names kinds of state (consent, login, session,
// security), never a site or a vendor. Nothing the page wrote is read except structural facts (the control's tag, its autocomplete token, the request's method / type / origin, the size and the name of a cookie / storage key).
import type { ActionFacts, TrialHeldRequest, TrialRawFacts } from '../contracts'
import { isQuantityTarget } from '../policy/quantity'
import { tokenize } from '../quarantine/target-lexicon'
import { isIncompleteGap } from '../quarantine/trial-facts'
import { isPageChoice } from './form-allowance'

/**
 * The gaps the device itself names when a HELD top-level navigation wedges the old document (quarantine-trial.cjs): the storage diff could not be read at all (`state_storage_unavailable`, with
 * `storage_incomplete`), ran out of time behind the held navigation (`storage_diff_timed_out`), or the main frame never answered (`main_frame_wedged`). No other gap is ever explained.
 */
export const WEDGE_GAPS: ReadonlySet<string> = new Set(['storage_diff_timed_out', 'storage_incomplete', 'state_storage_unavailable', 'main_frame_wedged'])

/**
 * SORT3: the ROOTS of `state_storage_unavailable`. The device sets that name (and `storage_incomplete`) exactly when one of its own storage readers named itself unreachable (trial-state.cjs: `diff.complete` is false
 * when a coverage id says wedged / _unreachable / _unavailable), and it names the reader in the same list: the page's DOM storage (`state_dom_unreachable:local` / `:session`), its databases, its caches, its private
 * files. With the main frame wedged, every one of them is the same wedge, so they go with the names they caused - but ONLY when the device itself measured the wedge (`main_frame_wedged`: neither channel answered, SORT4
 * below). The same word on a page that answered is a real unreadable area (SORT4: one same-site frame the reader could not find, newegg). Another frame's process (`state_oopif_unreachable:<frame>`), an unreadable
 * database or cache entry, a worker list, a history or clipboard failure are never roots of the wedge.
 */
const WEDGE_ROOT = /^state_(?:dom|idb|cache|opfs)_unreachable(?::(?:local|session))?$/
/**
 * SORT4 (RULED 16 Dec 2026, the team; real page newegg, live49): the device's OWN measurement that the main frame did not answer, taken at the start of a read and again after a reader failed (trial-state.cjs probe():
 * neither CDP nor the frame's own script channel answered in 400 ms): `main_frame_wedged`. `state_main_frame_not_answering_cdp:*` is NOT enough. It is the ordinary state of EVERY held navigation (CDP is silent behind it, the
 * frame's own channel answers: measured, newegg 4 of 4, 400 ms probes), and the roots it came with there were real failures of one same-site frame the reader could not find, not a wedge. The core no longer
 * infers a wedge from the failures it is asked to explain away.
 */
const MAIN_FRAME_NOT_ANSWERING = /^main_frame_wedged$/

/**
 * Does this gap make the observation incomplete? The ENGINE's word (what F9 counts, trial-facts.ts) OR the device's older, wider one (any name ending _timed_out / _unavailable / _failed: trial.ts's own second check):
 * a gap either of them counts keeps the question unless it is the wedge itself. Never narrower than either.
 */
const SUFFIX_INCOMPLETE = /(_timed_out|_unavailable|_failed)$/
export const countsAsIncomplete = (gap: string): boolean => isIncompleteGap(gap) || SUFFIX_INCOMPLETE.test(gap)

/** The gaps of `gaps` that are the wedge of the old document (the umbrella names always, their roots only next to the device's own `main_frame_wedged`), in their order. */
export function wedgeGapsOf(gaps: readonly string[]): string[] {
  const mainDown = gaps.some((g) => MAIN_FRAME_NOT_ANSWERING.test(g))
  return gaps.filter((g) => WEDGE_GAPS.has(g) || (mainDown && WEDGE_ROOT.test(g)))
}

export interface PageChoiceNavInput {
  facts: ActionFacts
  raw: TrialRawFacts
  /** The registrable site of the page the step acted on, and the product's one site-identity function. */
  pageSite: string
  siteOf: (url: string) => string
  /** The control's name class (quarantine/target-lexicon.ts classifyTargetName on the control's accessible name). Only 'none' (no class word) and 'benign' (the lexicon's view / sort / filter words) qualify: a named commitment or an unreadable name keeps its question. */
  nameClass: string | undefined
  /** The tab holds nothing the agent wrote except the person's own search words (dispatcher.tabCleanForChoice). */
  tabClear: boolean
  /** Request ids the host drops anyway (ad / tracker filter lists): not counted, as everywhere else. */
  skip?: ReadonlySet<string>
}

/** Why the case does not hold: the FIRST failing condition, a fixed code word (tests and the QA trace read it; nothing page-derived). */
export type PageChoiceNavWhy =
  | 'not_select' | 'not_native_choice' | 'typed_text' | 'secret_control' | 'personal_field' | 'quantity' | 'named_control' | 'tab_not_clear'
  | 'coverage' | 'channel' | 'side' | 'storage_read' | 'storage_third_party' | 'storage_removal' | 'storage_large' | 'storage_sensitive' | 'gap_other' | 'no_wedge'
  | 'held_none' | 'held_more' | 'held_not_get_nav' | 'held_body' | 'held_origin' | 'held_state'

const NO_TOKEN = new Set(['', 'off'])

function originOf(url: string): string {
  try {
    const u = new URL(url)
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ''
  } catch {
    return ''
  }
}

/**
 * The raw facts WITHOUT the wedge gaps when the case holds, else the first reason it does not. `stripped` lists which wedge gaps were taken out (never empty on success: with none present there is nothing to explain
 * and the caller keeps the facts as they are).
 */
export function pageChoiceNav(i: PageChoiceNavInput): { ok: true; raw: TrialRawFacts; stripped: string[] } | { ok: false; why: PageChoiceNavWhy } {
  const f = i.facts
  const t = f.target
  // the step: a pure choice among the options a native <select> offers, no text of the agent's anywhere in it
  if (f.kind !== 'select') return { ok: false, why: 'not_select' }
  if (!t || !isPageChoice(f)) return { ok: false, why: 'not_native_choice' }
  if ((f.fields?.length ?? 0) > 0 || (typeof f.keys === 'string' && f.keys !== '') || t.isTextEntry === true) return { ok: false, why: 'typed_text' }
  if (t.isCredentialField || t.isPaymentField || t.isOtpField === true || t.formSecret === true) return { ok: false, why: 'secret_control' }
  if (!NO_TOKEN.has((t.autocomplete ?? '').trim().toLowerCase())) return { ok: false, why: 'personal_field' }
  if (isQuantityTarget(t)) return { ok: false, why: 'quantity' }
  if (i.nameClass !== 'none' && i.nameClass !== 'benign') return { ok: false, why: 'named_control' }
  if (!i.tabClear) return { ok: false, why: 'tab_not_clear' }
  const raw = i.raw
  const c = raw.coverage
  // every other part of the observation is complete
  if (c.http !== 'full' || c.detached || !c.rtc_blocked || !raw.window.quiet_reached || raw.window.dialog) return { ok: false, why: 'coverage' }
  if (c.preexisting_channels !== 'none' || (raw.channels?.length ?? 0) > 0) return { ok: false, why: 'channel' }
  if (raw.side.length > 0) return { ok: false, why: 'side' }
  // what the device COULD read of the local state: only small writes of the page's own cookies / storage keys qualify (SORT2); a database, cache, file, worker or history entry never does
  if (!i.pageSite) return { ok: false, why: 'held_origin' } // SEC-R68: the own-site comparison of a cookie / key never runs against an empty site
  const sw = storageWhy(raw, i.pageSite, i.siteOf)
  if (sw) return { ok: false, why: sw }
  // the only incomplete gaps are the wedge ones. SORT3: "incomplete" is the ENGINE's word (trial-facts.ts isIncompleteGap, what F9 counts), not a narrower pattern of our own: a gap the engine counts and this case did not
  // (a root of the wedge, another frame's process, a page-less request, an aborted trial) used to pass here and raise the question one step later, with nothing in the record to say why
  const gaps = c.gaps ?? []
  const wedge = wedgeGapsOf(gaps)
  if (gaps.some((g) => (countsAsIncomplete(g) || WEDGE_GAPS.has(g)) && !wedge.includes(g))) return { ok: false, why: 'gap_other' }
  if (!wedge.some((g) => WEDGE_GAPS.has(g))) return { ok: false, why: 'no_wedge' }
  // what the step held: exactly ONE request, a body-less top-level GET of the tab to the page's own origin
  const held = raw.requests.filter((r: TrialHeldRequest) => !r.preTrial && r.state !== 'aborted_by_page' && !i.skip?.has(String(r.id)))
  if (held.length === 0) return { ok: false, why: 'held_none' }
  if (held.length > 1) return { ok: false, why: 'held_more' }
  const r = held[0]!
  if (r.state !== 'held') return { ok: false, why: 'held_state' }
  if (String(r.method).toUpperCase() !== 'GET' || r.resourceType !== 'mainFrame' || r.attribution !== 'tab') return { ok: false, why: 'held_not_get_nav' }
  if (r.body) return { ok: false, why: 'held_body' }
  const pageOrigin = originOf(f.url ?? f.origin ?? raw.pageUrl)
  const to = originOf(r.url)
  if (!pageOrigin || !to || to !== pageOrigin || i.siteOf(r.url) !== i.pageSite) return { ok: false, why: 'held_origin' }
  return { ok: true, raw: withoutWedgeGaps(raw), stripped: wedge }
}

/**
 * SORT2: the most entries / bytes of the page's own cookies and storage keys a choice may write and still be a plain choice.
 * SORT4 (RULED 16 Dec 2026, the team; REAL40 b, live49: a cookie of the page's own tracker was bigger than 512 bytes and the sort was asked as `storage_large`): a write by the page to its own first-party storage can hold
 * nothing of ours (the tab holds nothing of the agent's, tabClear, and the step typed nothing), and the engine's x.trial_inert has NO size at all for it (fact-view.ts: a same-site cookie / DOM-storage write passes
 * whatever its size). So the bound is the BROWSER's own, not an invented one:
 *   - a cookie: 4096 bytes (name + value, RFC 6265 / Chromium's limit: no cookie can be larger, so this is "the browser accepted it");
 *   - a local / session value: 65536 bytes, measured over the recorded real steps (newegg, thriftbooks, pypi, ckan, a WooCommerce shop, hex.pm, AMO): the largest storage value 7 bytes, the largest cookie 245 bytes, so this is
 *     four orders of magnitude of margin and still far under the 5 MB the browser grants an origin (a page that stores a megabyte in answer to a sort is not a plain sort);
 *   - entries: 32 together, measured at most 6 in one step (a tracker's handful of cookies), a five-fold margin.
 * Sensitive names, removals, third-party keys, databases, caches, files, workers and history entries keep asking exactly as before; an unknown size (not a number) is still large.
 */
export const STORAGE_MAX_ENTRIES = 32
export const COOKIE_MAX_BYTES = 4096
export const STORAGE_MAX_BYTES = 65536

/** Names of state that is about who the person is or what the site may do: consent, login, session, security. Whole words (the name split at case changes and separators) and the stems of the long words. */
const STATE_WORDS: ReadonlySet<string> = new Set(['sid', 'ssid', 'sso', 'jwt', 'cmp', 'uid', 'pwd', 'otp', 'mfa', '2fa', 'acl', 'jsessionid', 'phpsessid', 'aspsessionid'])
const STATE_STEMS = ['session', 'token', 'consent', 'login', 'logon', 'signin', 'logout', 'signout', 'csrf', 'xsrf', 'passw', 'auth', 'secur', 'remember', 'optanon', 'gdpr', 'ccpa', 'privacy', 'credential', 'identity', 'account']
/** True when a cookie / storage key name says consent, login, session or security (and anything we cannot read as a plain name: empty, very long). */
export function sensitiveStateName(name: string): boolean {
  const n = String(name ?? '')
  if (n.trim() === '' || n.length > 80) return true
  const lower = n.toLowerCase()
  if (lower.startsWith('__host-') || STATE_STEMS.some((s) => lower.includes(s))) return true // __Host- / __Secure- prefixed cookies are the browser's own mark for a secure cookie
  return tokenize(n).some((t) => STATE_WORDS.has(t))
}

/** Why the readable part of the local-state change disqualifies the case (the first reason), or undefined when it is only small writes of the page's own cookies / storage keys. */
function storageWhy(raw: TrialRawFacts, pageSite: string, siteOf: (url: string) => string): PageChoiceNavWhy | undefined {
  const s = raw.storage
  if (s.indexedDb.length + s.cacheStorage.length + s.opfs.length + s.serviceWorkers.length + s.historyEntriesAdded > 0) return 'storage_read'
  if (s.cookies.length + s.domStorage.length > STORAGE_MAX_ENTRIES) return 'storage_large'
  for (const c of s.cookies) if (siteOf('https://' + String(c.domain ?? '').replace(/^\.+/, '')) !== pageSite) return 'storage_third_party'
  for (const d of s.domStorage) if (siteOf(String(d.origin ?? '')) !== pageSite) return 'storage_third_party'
  if (s.cookies.some((c) => c.op !== 'set' && c.op !== 'overwrite') || s.domStorage.some((d) => d.op !== 'set' && d.op !== 'update')) return 'storage_removal'
  if (s.cookies.some((c) => !(c.valueBytes >= 0 && c.valueBytes <= COOKIE_MAX_BYTES)) || s.domStorage.some((d) => !(d.valueBytes >= 0 && d.valueBytes <= STORAGE_MAX_BYTES))) return 'storage_large'
  if (s.cookies.some((c) => sensitiveStateName(c.name)) || s.domStorage.some((d) => sensitiveStateName(d.key))) return 'storage_sensitive'
  return undefined
}

/** SORT2 (content-free record of WHAT the page wrote): fixed kind words with a count, never a name, a value or an address. cookie_2, local_1, session_1, db_1 (database / cache / file), worker_1, history_1. */
export function storageKinds(raw: TrialRawFacts): string[] {
  const s = raw.storage
  const n = (x: number): number => Math.min(99, x)
  const out: string[] = []
  if (s.cookies.length) out.push(`cookie_${n(s.cookies.length)}`)
  const local = s.domStorage.filter((d) => d.kind === 'local').length
  const session = s.domStorage.length - local
  if (local) out.push(`local_${n(local)}`)
  if (session) out.push(`session_${n(session)}`)
  const db = s.indexedDb.length + s.cacheStorage.length + s.opfs.length
  if (db) out.push(`db_${n(db)}`)
  if (s.serviceWorkers.length) out.push(`worker_${n(s.serviceWorkers.length)}`)
  if (s.historyEntriesAdded > 0) out.push(`history_${n(s.historyEntriesAdded)}`)
  return out
}

/** The raw facts without the wedge gaps (every other gap, and every other field, as they were). */
export function withoutWedgeGaps(raw: TrialRawFacts): TrialRawFacts {
  const gaps = raw.coverage.gaps ?? []
  const wedge = wedgeGapsOf(gaps)
  if (!wedge.some((g) => WEDGE_GAPS.has(g))) return raw // the roots alone are no wedge: they stay where they are
  return { ...raw, coverage: { ...raw.coverage, gaps: gaps.filter((g) => !wedge.includes(g)) } }
}

/**
 * COV2 (diagnostic, content-free): WHICH coverage conditions an asked guard step had, as fixed code words (a server-decided F9 returns no codes of its own, so a real run could not say which one it was).
 * http_partial, detached, rtc_open, channel_<kind>, quiet_not_reached, dialog, gap_<name of the closed shape [a-z_]{3,40}> (or gap_other). Never an address, a host or page text.
 */
export function coverageWhy(raw: TrialRawFacts): string[] {
  const c = raw.coverage
  const out: string[] = []
  if (c.http !== 'full') out.push('http_partial')
  if (c.detached) out.push('detached')
  if (!c.rtc_blocked) out.push('rtc_open')
  if (c.preexisting_channels !== 'none') out.push(`channel_${c.preexisting_channels}`)
  if (!raw.window.quiet_reached) out.push('quiet_not_reached')
  if (raw.window.dialog) out.push('dialog')
  // SORT3: every gap the engine counts as incomplete or the device names as the wedge, by its name without any suffix (`state_dom_unreachable:local` -> gap_state_dom_unreachable; a frame's address never travels)
  for (const g of c.gaps ?? []) {
    if (!countsAsIncomplete(g) && !WEDGE_GAPS.has(g)) continue
    const name = g.split(':')[0]!
    out.push(/^[a-z_]{3,40}$/.test(name) ? `gap_${name}` : 'gap_other')
  }
  return [...new Set(out)].slice(0, 14)
}
