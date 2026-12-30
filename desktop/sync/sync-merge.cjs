'use strict';
// Launch plan, sync (plan Part 5.5): the three-way merge of one section. PURE: no Electron, no files, no clock, so it is tested alone with thousands of random edit sequences.
//
// A section is a list of items `{id, ...fields}`. Items have ids but no "changed at" time, so each computer keeps, per section, a copy of what it last synced (the BASE). For each id:
//
//   base  here          server        result
//   no    yes           no            new here: keep it, upload
//   no    no            yes           new on the server: add it here
//   no    yes           yes           added on both: the same item is one item; two different ones: the server's wins
//   yes   yes, same     no            removed elsewhere: remove it here
//   yes   yes, changed  no            removed elsewhere but changed here: keep it, upload
//   yes   no            yes, same     removed here: remove it on the server
//   yes   no            yes, changed  removed here but changed elsewhere: keep it (the server's)
//   yes   same          changed       changed elsewhere: take it
//   yes   changed       same          changed here: keep it, upload
//   yes   changed       changed       both changed: the server's wins ... except that a section may KEEP BOTH (`keepBoth`: bookmarks with different addresses)
//   yes   no            no            gone
//
// Equality is by canonical JSON (keys in order, so two items that say the same thing compare equal whatever order they were written in). The result is sorted by id, so every computer that
// reaches the same result writes the same list. `keepBoth(here, server)` may return extra items to keep next to the server's: it must give each a NEW id that is the same on every computer
// (`derivedId`), so a copy made on one computer and the same copy made on another are one item, and a second run of the merge adds nothing.
const crypto = require('node:crypto');

/** JSON with every object's keys in order. `undefined` fields are left out (as JSON.stringify does). */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map((item) => (item === undefined ? 'null' : canonical(item))).join(',') + ']';
  if (value && typeof value === 'object') {
    const parts = [];
    for (const key of Object.keys(value).sort()) if (value[key] !== undefined) parts.push(JSON.stringify(key) + ':' + canonical(value[key]));
    return '{' + parts.join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
const same = (a, b) => canonical(a) === canonical(b);

/** The id a kept-aside copy takes: the original's id and a short hash of the copy's own content, so the same copy has the same id on every computer. */
const derivedId = (item) => `${item.id}~${crypto.createHash('sha256').update(canonical(item)).digest('hex').slice(0, 8)}`;

/** An id-keyed map of a list (an item with no text id is dropped; a repeated id keeps its first). */
function indexOf(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) if (item && typeof item === 'object' && typeof item.id === 'string' && item.id && !map.has(item.id)) map.set(item.id, item);
  return map;
}
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Bookmarks: both sides changed the same bookmark to a different address, so keep this computer's too (as a new item with a derived id). Anything else: the server's wins. */
function keepBothByAddress(here, server) {
  if (typeof here.url === 'string' && typeof server.url === 'string' && here.url !== server.url) return [{ ...here, id: derivedId(here) }];
  return [];
}

/**
 * Marks no sync takes away (`lasting`, fields that are `true` or not there: bookmarks, `personOnly` and `tor`). A computer with an Acira from before the mark drops the word when it takes a row, and sends the row back without
 * it: that says nothing about the mark. So the rows are merged without the word, and it is laid back on every item that has it here or on the server, for the address it was put on (another address is another page). A row that only
 * lacks the word on the server is not sent again for that: the older computer would drop it again, and the two would send each other the same row for good. A new item goes up with its word.
 * Two things a mark may say of itself (15.1):
 *   ofItem   it is the item's own for good, whatever its address; what the last round knew of it (the base) counts too, for an item deleted here and changed elsewhere, which comes back
 *   again    a server that lacks it is told again, but only in the first round after the app started (the `again` of a round). One upload a start beside an older computer, none once everybody knows the word; without it a computer that
 *            came to the newer Acira after its row had lost the word would never hear of it
 */
const marksOf = (lasting) => (typeof lasting === 'string' ? [{ field: lasting }] : lasting || []);
function lastingMarks(marks, { base, here, server }) {
  const bare = (item) => { if (!item || typeof item !== 'object' || !marks.some(({ field }) => item[field] !== undefined)) return item; const rest = { ...item }; for (const { field } of marks) delete rest[field]; return rest; };
  const list = (value) => (Array.isArray(value) ? value : []), sides = [...list(here), ...list(server)];
  const place = ({ ofItem }, id, item) => JSON.stringify(ofItem ? [id] : [id, item.url ?? null]);
  // (an item kept aside by `keepBoth` is this computer's own item under a derived id: it has the mark that one had)
  const places = marks.map((mark) => new Set([...sides, ...(mark.ofItem ? list(base) : [])].filter((item) => item && item[mark.field] === true).flatMap((item) => [place(mark, item.id, item), place(mark, derivedId(bare(item)), item)])));
  const lay = (item) => { const own = marks.filter((mark, at) => places[at].has(place(mark, item.id, item))); return own.length ? { ...item, ...Object.fromEntries(own.map(({ field }) => [field, true])) } : item; };
  return { bare: (list) => (Array.isArray(list) ? list.map(bare) : list), lay: (items) => items.map(lay) };
}
/** What a round leaves behind when nothing goes up: the merged list as the server has it (the base copy stands in for the server's list in the next rounds, so it may not say more than the server does), and apart from it the `words`
 *  (`again`) the server lacks and this computer knows: [{id, <field>: true}]. */
function apartFromServer(items, server, lasting) {
  const marks = marksOf(lasting).filter((mark) => mark.again), there = indexOf(server), words = [];
  if (!marks.length) return { base: items, words };
  return { words, base: items.map((item) => {
    const lacking = marks.filter(({ field }) => item[field] === true && there.get(item.id)?.[field] !== true); if (!lacking.length) return item;
    const rest = { ...item }; for (const { field } of lacking) delete rest[field];
    words.push({ id: item.id, ...Object.fromEntries(lacking.map(({ field }) => [field, true])) }); return rest;
  }) };
}
/** The base with those words again, for the next merge. */
const withWords = (items, words) => { const by = indexOf(words); return by.size ? items.map((item) => (by.has(item.id) ? { ...item, ...by.get(item.id) } : item)) : items; };

/**
 * @param {{base: object[], here: object[], server: object[]}} sides  the copy last synced, this computer's items now, the server's items now
 * @param {{keepBoth?: (here: object, server: object) => object[], resolve?: (here: object, server: object) => object, lasting?: string | {field: string, ofItem?: boolean, again?: boolean}[] | null, again?: boolean}} [options]  `resolve` picks the winner of a both-changed item (default: the server's); `lasting`, `again`: see lastingMarks
 * @returns {{items: object[], hereChanged: boolean, serverChanged: boolean, kept: number}}
 *   items          the merged list, sorted by id
 *   hereChanged    the result differs from `here` (apply it on this computer)
 *   serverChanged  the result differs from `server` (upload it)
 *   kept           how many extra items `keepBoth` made
 */
function merge({ base, here, server }, { keepBoth = null, resolve = null, lasting = null, again = false } = {}) {
  const marks = marksOf(lasting);
  if (marks.length) {
    const mark = lastingMarks(marks, { base, here, server }), bare = { base: mark.bare(base), here: mark.bare(here), server: mark.bare(server) };
    const merged = merge(bare, { keepBoth, resolve }), items = mark.lay(merged.items), own = indexOf(here), there = indexOf(server);
    const lacked = (side, which) => items.some((item) => which.some(({ field }) => item[field] === true && side.get(item.id)?.[field] !== true));
    return { ...merged, items, hereChanged: merged.hereChanged || lacked(own, marks), serverChanged: merged.serverChanged || (again && lacked(there, marks.filter((item) => item.again))) };
  }
  const b = indexOf(base), h = indexOf(here), s = indexOf(server);
  const out = new Map();
  let kept = 0;
  for (const id of new Set([...b.keys(), ...h.keys(), ...s.keys()])) {
    const inBase = b.has(id), inHere = h.has(id), inServer = s.has(id);
    const base0 = b.get(id), here0 = h.get(id), server0 = s.get(id);
    if (!inHere && !inServer) continue; // gone on both sides (or never was)
    if (inHere && !inServer) {
      // new here, or removed elsewhere: removed there and untouched here goes; changed here stays
      if (!inBase || !same(here0, base0)) out.set(id, here0);
      continue;
    }
    if (!inHere && inServer) {
      // new on the server, or removed here: removed here and untouched there goes; changed there stays
      if (!inBase || !same(server0, base0)) out.set(id, server0);
      continue;
    }
    // on both sides
    if (same(here0, server0)) { out.set(id, server0); continue; }
    if (inBase && same(here0, base0)) { out.set(id, server0); continue; } // changed elsewhere only
    if (inBase && same(server0, base0)) { out.set(id, here0); continue; } // changed here only
    // both changed (or both added, differently): the server's wins; a section may keep this computer's too, or pick the winner itself (`resolve`: passwords, the newer `updatedAt`)
    out.set(id, resolve ? resolve(here0, server0) : server0);
    // An extra whose derived id is already an item (here, on the server, or removed since the base) is that item: nothing is added, so a second run adds nothing.
    if (keepBoth) for (const extra of keepBoth(here0, server0) || []) if (extra && typeof extra.id === 'string' && extra.id && !h.has(extra.id) && !s.has(extra.id) && !b.has(extra.id) && !out.has(extra.id)) { out.set(extra.id, extra); kept++; }
  }
  const items = [...out.values()].sort(byId);
  const sameList = (list) => { const m = indexOf(list); return m.size === items.length && items.every((item) => m.has(item.id) && same(m.get(item.id), item)); };
  return { items, hereChanged: !sameList(here), serverChanged: !sameList(server), kept };
}

/**
 * One round of syncing one section, with the three things only the caller knows how to do handed in. The base is changed ONLY when the server holds what the base says:
 *   readServer()                       -> {items, version}   (version 0: nothing there yet)
 *   writeServer(items, version)        -> {ok: true, version: newVersion} | {conflict: true}   (the caller turns the server's refusals into this; any other failure throws)
 *   applyHere(items, merged)           what this computer now shows (called only when the result differs from what is here); may answer what it really shows now, when it could not take everything
 *   mergeWith(sides, options)          the merge itself (sync-held.cjs gives one that knows what this computer could not take)
 *   again                              the first round of this section after the start (lastingMarks)
 * A lost race (conflict) reads again and merges again, up to `tries` times, and then gives up for this round ({status: 'busy'}); this computer already holds the merged items by then, and the
 * base stays what it was, so the next round sees the local items as what they are (new or changed here) and loses nothing. A failure of any callback leaves the same state.
 * Returns {status: 'synced' | 'busy', base, words (apartFromServer, when nothing went up), version, items, applied: boolean (this computer's items changed), uploaded: boolean}.
 */
async function syncRound({ base, here, readServer, writeServer, applyHere, keepBoth = null, resolve = null, lasting = null, again = false, tries = 3, mergeWith = merge }) {
  let current = here, applied = false;
  for (let attempt = 0; attempt < tries; attempt++) {
    const server = await readServer();
    const merged = mergeWith({ base, here: current, server: server.items }, { keepBoth, resolve, lasting, again });
    if (merged.hereChanged) { current = (await applyHere(merged.items, merged)) ?? merged.items; applied = true; }
    if (!merged.serverChanged) return { status: 'synced', ...apartFromServer(merged.items, server.items, lasting), version: server.version, items: merged.items, applied, uploaded: false };
    const put = await writeServer(merged.items, server.version);
    if (put && put.ok) return { status: 'synced', base: merged.items, version: put.version, items: merged.items, applied, uploaded: true };
  }
  return { status: 'busy', base, version: null, items: current, applied, uploaded: false };
}

/**
 * What an adapter must do to turn this computer's items (`here`) into the merged `items`: the items to add, the ones to change (same id, other content), the ids to remove, and what the removed ones were
 * (an adapter that has no id to find an item by, such as a permission, reads it from there).
 */
function planOf(here, items) {
  const h = indexOf(here), r = indexOf(items), add = [], change = [], remove = [], removed = [];
  for (const [id, item] of r) { if (!h.has(id)) add.push(item); else if (!same(h.get(id), item)) change.push(item); }
  for (const [id, item] of h) if (!r.has(id)) { remove.push(id); removed.push(item); }
  return { items: [...r.values()].sort(byId), add, change, remove, removed };
}

module.exports = { merge, syncRound, withWords, planOf, canonical, same, derivedId, keepBothByAddress, indexOf };
