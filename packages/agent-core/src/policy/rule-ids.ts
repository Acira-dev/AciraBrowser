// SPDX-License-Identifier: AGPL-3.0-only
// FIX9 (E2E1 OURS-2, RULED 10 Dec 2026 by the team): a rule's id is an OPAQUE token. It rides on the wire in every step record (`rules[].id`, guard/record-schemas.ts RULE_ID: letters, digits,
// `_ . : -`, at most 64) and in the held-request records' `ruleIds`; it is never a place to carry a site, a path or any text. The task card used to build ids with the site's origin inside
// (`<card>:read:https://host:port`, `:asked:<kind>:<origin>`, `:noask:`, `:edit:`), which the schema refuses (a `/`, and more than 64 characters): the server refused the WHOLE step record and the device fell
// back to the strict answer on every later step of a task that named a website. The id of such a row is now `prefix + kind + a short stable digest of the site`; the site itself is read from the rule's
// own `origin` (the id-to-rule mapping lives on the device, in the run's task rules), never parsed back out of the id.
import { createHash } from 'node:crypto'

/** The longest id the wire takes (guard/record-schemas.ts RULE_ID is the same limit; test/guard/fix9-rule-ids.test.ts proves they agree). */
export const MAX_WIRE_RULE_ID = 64
/** The characters the wire takes in a rule id. */
export const WIRE_RULE_ID: RegExp = /^[A-Za-z0-9_.:-]{1,64}$/

const hex = (s: string, n: number): string => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, n)

/**
 * The opaque, stable tag of a site in a rule id: `s` + 12 hex of the SHA-256 of the site as the card names it (the same site always gives the same tag; two sites differ). It is NOT a secret and not a
 * way to read the site back: the rule's `origin` field holds the site.
 */
export function siteTag(site: string | undefined): string {
  return site === undefined || site === '' ? 'all' : `s${hex(site, 12)}`
}

/**
 * `prefix + tail` as a rule id the wire takes, whatever the run id (an outside agent's run id can be 40 characters) or the card number: when the pair is too long or holds a character the wire
 * refuses, the PREFIX is replaced by its digest (`c_` + 16 hex) and the tail (kind, class, site tag) is kept whole, so the readers that look at the kind of a row (`:asked:`, `:plan:`, `limit:`) still read it.
 */
export function cardRuleId(prefix: string, tail: string, head = ''): string {
  const id = `${head}${prefix}${tail}`
  if (WIRE_RULE_ID.test(id)) return id
  // `head` is a fixed marker a reader looks for at the start of the id (`limit:`): it survives the shortening
  const short = `${head}c_${hex(prefix, 16)}${tail}`
  if (WIRE_RULE_ID.test(short)) return short
  // a tail that is itself too long or unsafe (never produced by this code): the whole id is a digest
  return `${WIRE_RULE_ID.test(head) ? head : ''}w_${hex(id, 32)}`
}

/** Counts of ids met that the wire would refuse (never produced by the code above; an id saved by an older version, a hand-made one). Counts only, no id. */
const unsafeSeen = { count: 0 }
export const unsafeRuleIdCount = (): number => unsafeSeen.count
export function resetUnsafeRuleIdCount(): void {
  unsafeSeen.count = 0
}

/**
 * The id as it goes on the wire: the id itself when the wire takes it, else `w_` + 32 hex of its digest (counted). The record is then ACCEPTED and decided on the rule's typed fields; the digest only
 * labels the rule in the answer's ids, so a reader that wants the rule behind an id the device never made (a saved rule it does not know) finds none, which is the stricter reading.
 */
export function wireRuleId(id: string): string {
  if (WIRE_RULE_ID.test(id)) return id
  unsafeSeen.count++
  return `w_${hex(id, 32)}`
}
