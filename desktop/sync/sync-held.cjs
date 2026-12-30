'use strict';
// 15.1, sync: the items a computer could not take. An adapter reports them (`skipped`: a 17th Space, a setting that needs the person's OK, a row its checks refuse, a kind a newer Acira sends). They belong to the account and to the
// computers that do have them, so what this computer lacks must never read as "removed here", and what it kept instead must never read as "changed here". PURE: no Electron, no files.
//
// Beside the base copy each section keeps a note per such item: {id, had, server}
//   had      what this computer had instead when it could not take the item (null: nothing)
//   server   what the server holds (null: the item was removed elsewhere and could not be removed here)
// Until 15.1 the base copy simply left these items out, and that base also stood in for the server's list while the server had not moved: the next upload dropped the items, and the other computers removed them.
//
// In the next rounds, per note:
//   the person changed or deleted the item HERE since    that is the newer word: it goes up like any change (what was never here, `had` null, cannot be deleted here)
//   nothing moved, an ordinary round                     the item stays out of the merge: the server keeps what it has, this computer too (nothing is tried again every few minutes)
//   nothing moved, a launch or "Sync now" (`retry`)      it is tried again (there may be room now); the server's item was never touched, whatever comes of it
//   the server's changed                                 the ordinary rules, against what this computer had
//
// An adapter that says nothing is not believed: what does not read back as it was asked for is noted too (`untaken`).
const { merge, same, indexOf } = require('./sync-merge.cjs');
const { bare } = require('./sync-places.cjs');

const equal = (a, b) => (a && b ? same(a, b) : !a && !b);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** sync-merge.cjs `merge`, with the notes of the last round. Also returns `untouched`: the ids that were left out (this computer's side of them is not to be written, added or removed). */
function mergeHeld({ base, here, server }, options, { held = [], retry = false } = {}) {
  const b = indexOf(base), h = indexOf(here), s = indexOf(server), untouched = new Set(), kept = [];
  for (const note of held) {
    const now = h.get(note.id) ?? null, there = s.get(note.id) ?? null, moved = !equal(now, note.had);
    if (!retry && !moved && equal(there, note.server)) {
      untouched.add(note.id); if (there) kept.push(there);
      b.delete(note.id); h.delete(note.id); s.delete(note.id);
      continue;
    }
    const from = moved && note.server ? note.server : note.had;
    if (from) b.set(note.id, from); else b.delete(note.id);
  }
  const merged = merge({ base: [...b.values()], here: [...h.values()], server: [...s.values()] }, options);
  return { ...merged, items: [...merged.items, ...kept].sort(byId), untouched };
}

/** The notes after a round: of the `ids` that were skipped or left out, those where this computer still differs from what the server holds (`server`, the whole list it has now; `here`, this computer's items now). */
function notesOf(ids, here, server, place = null) {
  const h = indexOf(here), s = indexOf(server);
  return [...ids].filter((id) => typeof id === 'string' && id && !equal(bare(h.get(id), place), bare(s.get(id), place))).sort().map((id) => ({ id, had: h.get(id) ?? null, server: s.get(id) ?? null }));
}

/** The base copy's own list: what both sides agree on. */
const agreed = (items, held) => { const out = new Set(held.map((note) => note.id)); return items.filter((item) => !out.has(item.id)); };
/** The server's whole list again, from the two. */
const wholeOf = (items, held) => [...items, ...held.flatMap((note) => (note.server ? [note.server] : []))].sort(byId);
/** Notes read from a file: null (not "none") when the file has none, i.e. an older Acira wrote it and its list may be short. */
const readNotes = (raw) => (Array.isArray(raw) ? raw.filter((note) => note && typeof note === 'object' && typeof note.id === 'string' && note.id).map(({ id, had, server }) => ({ id, had: had && had.id === id ? had : null, server: server && server.id === id ? server : null })) : null);

/**
 * The version a base copy is of, as it stands in the file. An Acira before 15.1 knows no notes: it takes `items` for the server's whole list when `version` is the server's, and its next upload would drop what the notes hold (going
 * back to Beta 15 on this file took a third of a workspaces list off the server). So a file with notes says a version no server row has: that Acira then reads the server's list first, as after any change made elsewhere. The real one is `at`.
 */
const NOT_WHOLE = -1;
const stamped = (version, held) => (held.length ? { version: NOT_WHOLE, at: version } : { version });
const versionIn = (raw) => (raw.version === NOT_WHOLE ? raw.at : raw.version);

/** After the changes were made here: the ids of the plan that do not read back as what was asked for, whether or not the section said so (a field it does not know, a name it cut, a removal it did not do). They were not taken.
 * One exception: a section that picks a winner itself (`resolve`, passwords: the newer one) may find the person's own newer word here while it applies (the same login under another id). By its own rule that one goes up.
 * Where an item stands (`place`, Spaces: `order`) is not a part of what it is: sync-places.cjs. */
function untaken(plan, items, current, { resolve = null, place = null } = {}) {
  const want = indexOf(items), now = indexOf(current);
  const newer = (id) => Boolean(resolve && now.has(id) && want.has(id)) && resolve(now.get(id), want.get(id)) === now.get(id);
  return [...plan.add, ...plan.change, ...plan.removed].map((item) => item.id).filter((id) => !equal(bare(now.get(id), place), bare(want.get(id), place)) && !newer(id));
}

module.exports = { mergeHeld, notesOf, agreed, wholeOf, readNotes, stamped, versionIn, untaken };
