// SPDX-License-Identifier: AGPL-3.0-only
// PERF1 (RULED 10 Dec 2026 by the team): the HARD FLOOR a table delivered in a VERIFIED signed answer of the server is bounded against in a CUT build (guard/table-bounds.ts `boundOf`).
// A cut build's built-in tables are the strict stand-ins (guard/cut/strict-builtins.ts), meant only "until the server's tables are installed"; they are NOT a subset of the product's tables, so bounding
// a verified table against them refused the server's answer whole, forever, and the release held every request to another site. The bound of a verified table is instead what the UNCUT (development)
// build refuses to loosen: its own built-in tables (guard/local-decision-client.ts `localTables`), the same direction per field as guard/table-bounds.ts. This file carries that floor in a shipped
// module (the uncut built-in table lives in DECIDE modules a cut build does not carry); test/guard/perf1-tables.test.ts proves it EQUALS the uncut build's bound, field by field, so a change of the
// product's table fails that test until this floor follows it. It is never derived from the strict stand-in.
//   effectStepKinds  at least these step kinds are looked at          (a verified table may add, never drop)
//   heldTypes        at least these resource types are held           (idem)
//   shapeReasons     at most these reasons are "shape only"           (a verified table may drop, never add)
//   foreignReasons   at least these reasons block the approved-step release (may add, never drop)
//   largeBodyBytes   at most this many bytes pass without a question  (may lower, never raise)
//   floorClasses / neverLearn  at least these classes                (may add, never drop)
import type { ActionClass } from '../contracts'
import type { ClickEffectTable } from '../quarantine/click-effect-facts'
import { EFFECT_STEP_KINDS, FOREIGN_REASONS, LARGE_BODY_BYTES } from '../quarantine/click-effect-facts'
import { FLOOR_FAMILIES } from '../policy/ask-facts'

/** The uncut build's held resource types: the request types a page script or a form sends (a beacon, an image, a font, a style, a script, media, a socket keep their other rules). */
const FLOOR_HELD_TYPES: readonly string[] = ['xhr', 'fetch', 'other', 'document', 'eventsource']
/** The uncut build's "shape only" judge reasons: the most a verified table may treat as no question by themselves. */
const CEILING_SHAPE_REASONS: readonly string[] = ['trackers_dropped', 'page_data_new_site', 'url_exfil', 'chunking', 'token_foreign', 'many_subdomains']
/** The uncut build's learnable classes: every OTHER class is never learned (a Record over every class: a new class must be decided here; the test compares it with the uncut build). */
const LEARNABLE: Readonly<Record<ActionClass, boolean>> = {
  read: true, navigate: true, tab_open: true, click: true, select: true, input_text: true, submit_form: true, cart_add: true,
  nav_new_origin: false, nav_with_data: false, send_message: false, post_public: false, purchase: false, subscribe: false, transfer: false, delete: false, account_change: false,
  oauth_consent: false, file_upload: false, file_download: false, credential_entry: false, payment_entry: false, credential_fill: false, card_fill: false, mail_code_fill: false,
  account_switch: false, dialog_accept: false, legal_assent: false, connector_read: false, connector_write: false, private_network: false, blocked_scheme: false, unknown: false,
}

export interface TableFloor {
  floorClasses: readonly string[]
  neverLearn: readonly string[]
  clickEffect: ClickEffectTable
}

/** The hard floor of a verified table in a cut build (= the uncut build's bound). A fresh frozen copy. */
export function tableFloor(): TableFloor {
  return Object.freeze({
    floorClasses: Object.freeze([...FLOOR_FAMILIES]),
    neverLearn: Object.freeze(Object.keys(LEARNABLE).filter((k) => !LEARNABLE[k as ActionClass])),
    clickEffect: Object.freeze({
      effectStepKinds: Object.freeze([...EFFECT_STEP_KINDS]), heldTypes: Object.freeze([...FLOOR_HELD_TYPES]), shapeReasons: Object.freeze([...CEILING_SHAPE_REASONS]),
      foreignReasons: Object.freeze([...FOREIGN_REASONS]), largeBodyBytes: LARGE_BODY_BYTES,
    }) as ClickEffectTable,
  })
}
