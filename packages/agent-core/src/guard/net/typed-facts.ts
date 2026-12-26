// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the privacy guard in code. The connection refuses to send any body that is not "typed facts only": plain JSON, a KNOWN key name, and no string over
// 64 characters except the fields that carry a site name (a host, up to 253). Page text, URLs with paths, element labels and the like can therefore never leave, even by a bug.
// The key list is the union of the server's request bodies (services/acira-guard/src/protocol/messages.ts); a new field needs a line here and there.

// WIRE2: the records of the generic `decide` call (`{ m, i }`) are declared ONCE, in guard/record-schemas.ts (strict schemas): their key names come from there (`RECORD_KEYS`), so a new field of a
// record is one declaration. The credential (the account's access token) is NOT a fact and never goes through here: it travels as an HTTP header (guard/net/transport.ts), outside every body.
import { RECORD_KEYS } from '../record-schemas'

export const FACT_KEYS: ReadonlySet<string> = new Set([
  // register_install
  'public_key', 'pow_counter', 'platform', 'app_version',
  // permit
  'intent_kind', 'principal', 'posture', 'profile_id', 'home_profile_id', 'chat_id', 'follow_up', 'sites', 'named', 'current_site', 'apps_count', 'rule_rows',
  'lease_sites', 'rules_version', 'policy_version', 'stats_off', 'class', 'decision', 'locked', 'has_element_rule',
  // decide_step / case / request
  'step_no', 'phase', 'digest_mac', 'action_class', 'tier', 'site', 'dest_site', 'why_class', 'verb_class', 'flags', 'amount_known', 'amount_vs_cap', 'upload_count',
  'upload_all_user_picked', 'recipient_count', 'page_extras_count', 'carried', 'tab_foreign', 'tripwire_count', 'hidden_text_count', 'triggers', 'lease_covers_action',
  'cleared_count', 'afacts', 'confidence', 'amount_vs_dfacts', 'method_class', 'resource_type', 'same_site', 'bytes_class', 'attribution', 'risk_flags', 'opaque_bodies', 'dest_count',
  // record_answer / end_task / tables / explain_site
  'approval_id', 'choice', 'via', 'reason_class', 'question_tpl', 'reason', 'steps_taken', 'have_version',
  // decide_ask (WIRE1): the question model's facts; record_answer's own fields
  'point', 'family', 'place', 'dest_place', 'carried_known', 'carried_labels', 'foreign_labels', 'person_rule', 'injection', 'form_commit', 'beyond_request', 'verified', 'search_title',
  'clear', 'level', 'flows', 'from', 'to', 'title_only', 'web_search', 'doc_dest', 'any_read', 'remembered', 'ask_key',
  // report_offline (WIRE1)
  'tasks', 'task_id', 'started_at', 'have', // FIX6: `have` = the id of the offline grant this install holds
  // decide (WIRE2): the method name and the record; the record's own keys come from its schema
  'cont', 'ct', 'ca', 'cc', 'cu', 'ck', 'c1', 'c2', // EFF-U1: the Continue voucher the server's end answer gave (permit/continue.ts): the paused task's id, the account tag, its end, the signing key and the signature in two halves; opaque tokens, brought back with the next permit of the same chat
  'm', 'i', 'sid', 'ap', 'rc', 'rep', 'r', // CREDIT12: rep = the end report's refused / failed step ids and a yes to a download (short tokens); // CREDIT10: ap = the person allowed a question of this step (a flag, pricing only); CREDIT3: sid = the device's step identity (a short token)
  ...RECORD_KEYS,
])

/** Fields that hold a site name (a host name): up to 253 characters, host characters only. Their array items are checked the same way. */
const SITE_KEYS = new Set(['site', 'dest_site', 'current_site', 'carried', 'tab_foreign', 'lease_sites'])
/** WIRE1: fields that hold a place label (a site, `mcp:<app>`, `vault`, `file`, `account`, `web:search` ...): up to 120 characters from a closed pattern. */
const LABEL_KEYS = new Set(['place', 'dest_place', 'carried_labels', 'foreign_labels', 'from', 'to'])
/** WIRE1: fields that hold an opaque remembered-yes key made by the question model (`do|<site>|<family>` ...): up to 200 characters from a closed pattern. */
const KEY_KEYS = new Set(['remembered', 'ask_key'])
const MAX_STRING = 64
const MAX_SITE = 253
const CARRIED_KINDS: ReadonlySet<string> = new Set(['none', 'read_link', 'own_words', 'bare_home', 'public_words', 'composed'])
const MAX_DEPTH = 10
const MAX_NODES = 30000
/** WIRE2: record fields that hold a site name where '' means unknown / own site */
const SITE_KEYS_OPT = new Set(['destSite', 'actedSite', 'privateSites', 'pageSite']) // EFF-U5: pageSite = the page's registrable site (a host, never an address)
/** WIRE2: record fields that hold an origin (scheme + host, no path) */
const ORIGIN_KEYS = new Set(['origin', 'form_action_origin', 'taint_source_origin'])
const ORIGIN_RE = /^[a-z][a-z0-9+.-]{0,14}:\/\/[A-Za-z0-9.:\-[\]]{1,253}$/
/** WIRE2: the derived-fact names of a case record (`x.is_write`, `x.bound.3`): their values are booleans / numbers only (the server's schema checks it) */
const X_KEY_RE = /^x\.[a-z0-9_]{1,48}(\.[0-9]{1,3})?$/
const SITE_RE = /^(\*|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)$/i
const LABEL_RE = /^[a-z0-9*][a-z0-9._:*-]{0,119}$/
/** FIX13: a place label in a record's site field (no `*`): the record schema's own site alphabet (guard/record-schemas.ts SITE), at most 120 characters */
const PLACE_RE = /^[a-z0-9][a-z0-9._:-]{0,119}$/
const KEY_RE = /^[A-Za-z0-9._:*|,>-]{1,200}$/

export interface TypedFactsVerdict { ok: boolean; path?: string; why?: 'unknown_key' | 'long_string' | 'bad_site' | 'bad_type' | 'too_deep' | 'too_big' | 'bad_token' }

// FIX2 (L2): the guard is a CONTENT check, not only a shape fence. A free string value is an opaque TOKEN: letters, digits and `_ . : + / = * -` (no space, no `@`, no punctuation a sentence or an address needs), at most 64
// characters; the derived-fact keys (`x.*`) carry only a boolean or a number; a number is finite and bounded; the whole body has a bounded number of nodes and characters; and the check returns a DEEP COPY made from the very
// values it checked (every property is read ONCE), which is what the connection queues, signs and sends: nothing the caller shares, mutates or hides behind a getter after the check can reach the wire.
const TOKEN_RE = /^[A-Za-z0-9_.:+/=*-]*$/
const DISPLAY_TOKEN_RE = /^@acira\.d[0-9]{1,6}@$/
const MAX_NUMBER = 1e15
const MAX_CHARS = 100_000
const FAIL = Symbol('typed-facts-offence')
export type TypedFactsCopy = { ok: true; copy: unknown } | { ok: false; path: string; why: NonNullable<TypedFactsVerdict['why']> }

/** Is `body` typed facts only? Returns a deep copy of it (the only thing that may be sent), or the first offence (path + kind, never the offending value). */
export function checkTypedFactsCopy(body: unknown, keys: ReadonlySet<string> = FACT_KEYS): TypedFactsCopy {
  let nodes = 0
  let chars = 0
  let offence: { path: string; why: NonNullable<TypedFactsVerdict['why']> } | null = null
  const bad = (path: string, why: NonNullable<TypedFactsVerdict['why']>): typeof FAIL => { offence = { path, why }; return FAIL }
  const text = (value: string, path: string): string | typeof FAIL => (chars += value.length) > MAX_CHARS ? bad(path, 'too_big') : value
  const walk = (value: unknown, path: string, key: string | null, depth: number): unknown => {
    if (++nodes > MAX_NODES) return bad(path, 'too_big')
    if (depth > MAX_DEPTH) return bad(path, 'too_deep')
    if (value === null || typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= MAX_NUMBER ? value : bad(path, 'bad_type')
    if (typeof value === 'string') {
      if (key !== null && X_KEY_RE.test(key)) return bad(path, 'bad_type') // a derived fact (`x.*`) is a boolean or a number, never text
      // WIRE4: a display token (`@acira.d<number>@`: the inert placeholder the policy puts where a page's own words would be, record-schemas.ts DISPLAY_TOKEN) is typed too; FIX2's content check had no room for its `@`
      if (value.length <= 24 && DISPLAY_TOKEN_RE.test(value)) return text(value, path)
      // FIX13: a record's site field also holds a PLACE label (`web:search-tool`, `acira:tabs`, `user_message`, `mcp:<app>`): the same closed alphabet the record's strict schema gives it (record-schemas.ts SITE: lower-case
      // letters, digits, `. _ : -`), at most 120 characters. Before, only host characters fitted, so the egress record of the web `search` tool (destSite `web:search-tool`) and of any run that had read a place
      // (privateSites `acira:tabs`, `user_message`, `mcp:<app>`) was refused here as `not_typed`, never sent, and answered by the fail-closed rule 3 (E2E3 part C: a plain search blocked flat).
      if (key !== null && SITE_KEYS_OPT.has(key)) return value === '' || (value.length <= MAX_SITE && SITE_RE.test(value)) || PLACE_RE.test(value) ? text(value, path) : bad(path, 'bad_site')
      if (key !== null && ORIGIN_KEYS.has(key)) return value.length <= 270 && ORIGIN_RE.test(value) ? text(value, path) : bad(path, 'bad_site')
      if (key === 'carried' && CARRIED_KINDS.has(value)) return text(value, path) // an egress record's `carried` is the provenance enum, not a site list
      if (key !== null && SITE_KEYS.has(key)) return value.length <= MAX_SITE && SITE_RE.test(value) ? text(value, path) : bad(path, 'bad_site')
      if (key !== null && LABEL_KEYS.has(key)) return LABEL_RE.test(value) ? text(value, path) : bad(path, 'bad_site')
      if (key !== null && KEY_KEYS.has(key)) return KEY_RE.test(value) ? text(value, path) : bad(path, 'long_string')
      if (value.length > MAX_STRING) return bad(path, 'long_string')
      return TOKEN_RE.test(value) ? text(value, path) : bad(path, 'bad_token')
    }
    if (Array.isArray(value)) {
      if (key !== null && X_KEY_RE.test(key)) return bad(path, 'bad_type')
      const out: unknown[] = []
      for (let i = 0; i < value.length; i++) { const r = walk(value[i], `${path}[${i}]`, key, depth + 1); if (r === FAIL) return FAIL; out.push(r) }
      return out
    }
    if (typeof value === 'object') {
      if (key !== null && X_KEY_RE.test(key)) return bad(path, 'bad_type')
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) return bad(path, 'bad_type')
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) { // `entries` reads every property once: the copy holds what was checked
        if (v === undefined) continue
        if (!keys.has(k) && !(keys === FACT_KEYS && X_KEY_RE.test(k))) return bad(`${path}.${k}`, 'unknown_key')
        const r = walk(v, `${path}.${k}`, k, depth + 1); if (r === FAIL) return FAIL
        Object.defineProperty(out, k, { value: r, enumerable: true, writable: true, configurable: true }) // never the `__proto__` setter
      }
      return out
    }
    return bad(path, 'bad_type')
  }
  const copy = walk(body, '$', null, 0)
  if (copy === FAIL) { const o = offence as { path: string; why: NonNullable<TypedFactsVerdict['why']> } | null; return { ok: false, path: o?.path ?? '$', why: o?.why ?? 'bad_type' } }
  return { ok: true, copy }
}

/** Is `body` typed facts only? Returns the first offence (path + kind, never the offending value). */
export function checkTypedFacts(body: unknown, keys: ReadonlySet<string> = FACT_KEYS): TypedFactsVerdict {
  const r = checkTypedFactsCopy(body, keys)
  return r.ok ? { ok: true } : { ok: false, path: r.path, why: r.why }
}
