// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT: the minimal STRICT built-ins a cut bundle (no decision logic on the device) uses instead of the product's own tables, until the server's signed tables arrive:
//   - the floor and never-learn lists are the device's own hard floor (guard/table-floor.ts). GUARD U9: the CLASS GRID of the away rules (which kinds are plain reads, which are risky) is no longer here: it is the
//     away table the server signs into the offline grant (guard/away-table.ts), and with no grant every kind but a read is refused while the server is away;
//   - the click-effect sentinel holds every request of an acting step to another site and asks for any judge flag and any body (no "shape only" reason, no size allowance).
import type { ClickEffectTable, SignedTables } from '../decision-client'
import { tableFloor } from '../table-floor'

/** The strict click-effect table: the step kinds and judge reasons are the sentinel's own vocabulary; nothing is "shape only" and no body is small enough to pass without a question. */
export const STRICT_CLICK_EFFECT: ClickEffectTable = Object.freeze({
  effectStepKinds: ['click', 'press', 'submit', 'type', 'fill', 'select', 'check', 'uncheck', 'drag'],
  heldTypes: ['xhr', 'fetch', 'other', 'document', 'eventsource', 'ping', 'websocket'],
  shapeReasons: [],
  foreignReasons: ['taint_origin', 'taint_profile', 'secret_foreign', 'key_foreign', 'page_data_new_site', 'url_exfil', 'many_subdomains', 'chunking', 'private_net', 'instruction_like', 'instruction_like_write', 'exotic_scheme'],
  largeBodyBytes: 0,
}) as ClickEffectTable

/** The tables of a cut bundle before (or without) the server's signed ones. The fact rows of the synchronous judges are left as they are (guard/sync-tables.ts: a known remainder, CUT.md). */
export function strictTables(): SignedTables {
  return { version: 'cut', signature: 'cut', floorClasses: [...tableFloor().floorClasses], neverLearn: [...tableFloor().neverLearn], clickEffect: STRICT_CLICK_EFFECT }
}
