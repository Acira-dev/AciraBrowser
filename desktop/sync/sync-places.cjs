'use strict';
// 15.1, sync: the order of a section whose items stand in a row (Spaces: `order`, named by the adapter's `place`), merged apart from what the items are. PURE: no Electron, no files.
//
// Until 15.1 the place was a part of the item, and that went wrong twice:
//   two computers that each add a Space name one place for both; each put its own first, sent that up, and the other turned it round again, at every round for ever
//   moving or deleting one Space renumbers all behind it, so a name given to one of those on another computer lost against a "change" nobody had made ("both changed: the account's")
// Now the items are merged without their places, and the row is one thing of its own: whoever moved something since the last round is right; both moved, or neither: the account's row. An item only one side has
// stands behind the one it stood behind there. What goes up is numbered 0, 1, 2 …, so no two items ever name one place. Numbers alone (a gap, a tie an older Acira left) are no change and send nothing.
const { same, indexOf } = require('./sync-merge.cjs');

const LAST = Number.MAX_SAFE_INTEGER;
const at = (item, place) => (Number.isFinite(item[place]) ? item[place] : LAST);

/** An item without its place. */
const bare = (item, place) => { if (!place || !item || !(place in item)) return item; const { [place]: _place, ...rest } = item; return rest; };
/** The ids that have a place, in their row; two that name one place stand by id, the same on every computer. */
const rowOf = (items, place) => [...indexOf(items).values()].filter((item) => place in item).sort((a, b) => at(a, place) - at(b, place) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((item) => item.id);
/** Do two rows put what they both have in the same order? */
function sameRow(a, b) {
  const inA = new Set(a), inB = new Set(b), left = a.filter((id) => inB.has(id)), right = b.filter((id) => inA.has(id));
  return left.every((id, index) => id === right[index]);
}
/** The row of a round. `had` is what this computer had at the last one: the base's row, or its own when it could not take that one. */
function mergeRow(base, here, server, had = base) {
  const lead = !sameRow(here, had) && sameRow(server, base) ? here : server, other = lead === here ? server : here, known = new Set(other), out = [...lead], placed = new Set(lead);
  other.forEach((id, index) => {
    if (placed.has(id)) return;
    let spot = index ? out.indexOf(other[index - 1]) + 1 : 0;
    while (spot < out.length && !known.has(out[spot])) spot += 1; // behind what is new there too: the account's own comes first
    out.splice(spot, 0, id); placed.add(id);
  });
  return out;
}

/**
 * One merge of a section with places. `mergeItems(sides)` merges the items without them (sync-held.cjs mergeHeld; it gets the notes without them too).
 * `had`: this computer's own row at the last round, when it could not take the account's (its Spaces were put away); `retry`: try that again. Same answer as sync-merge.cjs `merge`.
 */
function mergePlaced(place, { base, here, server }, mergeItems, { had = null, retry = false } = {}) {
  const without = (list) => list.map((item) => bare(item, place)), merged = mergeItems({ base: without(base), here: without(here), server: without(server) });
  const rows = { base: rowOf(base, place), here: rowOf(here, place), server: rowOf(server, place) }, row = mergeRow(base.length ? rows.base : rows.server, rows.here, rows.server, had || (base.length ? rows.base : rows.here));
  const h = indexOf(here), s = indexOf(server), stands = (item) => [h.get(item.id), s.get(item.id)].some((side) => side && place in side && same(bare(side, place), item)); // the side that won has a place
  const there = new Set(merged.items.filter(stands).map((item) => item.id)), numbers = new Map(row.filter((id) => there.has(id)).map((id, index) => [id, index]));
  const waits = Boolean(had) && !retry && sameRow(rows.here, had) && sameRow(rows.server, rows.base); // it could not take this very row, and nothing moved since
  return {
    ...merged, items: merged.items.map((item) => (numbers.has(item.id) ? { ...item, [place]: numbers.get(item.id) } : item)),
    hereChanged: merged.hereChanged || (!waits && !sameRow(rows.here, row)), serverChanged: merged.serverChanged || !sameRow(rows.server, row),
  };
}

/** The items with the places this computer really gives them (after the changes were made here): a second try in one round must not read the account's numbers as a move made here. */
function placedAs(items, current, place) {
  const now = indexOf(current);
  return items.map((item) => (place in item && now.has(item.id) && place in now.get(item.id) ? { ...item, [place]: now.get(item.id)[place] } : item));
}

module.exports = { bare, rowOf, sameRow, mergeRow, mergePlaced, placedAs };
