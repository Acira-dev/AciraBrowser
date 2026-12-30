'use strict';
// 15.1, sync: a workspace that stopped traveling. When a person locks ("secured") a workspace that is in their account, nothing of it may stay there, and the other computers keep theirs as their own. Until 15.1 it simply
// left the list, which reads as "deleted": the others lost the workspace and its pinned tabs were let go.
//
// Now a mark goes into the account's sealed list when the workspace, its folders, pinned tabs and icons leave it: {id:'apart:<id>', kind:'apart'}. No name, no icon, no color. A workspace is back when it is in the list and its mark is not.
// Small lists of ids, kept on this computer only (the engine's own file for the section) and written before anything is sent, say which side of it this computer is on:
//   mine     locked HERE while it was in the account. When it is an ordinary workspace again here, it goes back up under the same ids, so the others find it as the one they have, and there is no second copy
//   sent     ordinary again here and perhaps sent already: closed before it could note that it was, and locked again, it still knows that what the account has is its own word
//   theirs   locked on ANOTHER computer. This computer's own stays as it is, with all that is in it, and nothing of it is sent or taken, whatever is done to it here, until the one who locked it brings it back
// A workspace that was locked before it was ever synced has no mark: the account does not know it.
// An Acira before 15.1 does not know the mark. It does what it always did when a workspace leaves the list (its own goes), and its next upload may leave the mark out: whoever knows of the lock puts it back.
const { iconId } = require('./pin-icons.cjs');

const FILE = 'spaces-apart', WS = 'ws:', MARK = 'apart:', APART = 'apart';
const isApart = (item) => item.kind === APART;
const mark = (id) => ({ id: MARK + id.slice(WS.length), kind: APART });
const ids = (value) => new Set(Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id.startsWith(WS)) : []);

/** The list without the workspaces of `set` (ids) and what stands in them: folders, pinned tabs, those tabs' icons. */
function without(list, set) {
  if (!set.size) return list;
  const inside = (item) => set.has(item.id) || (typeof item.workspace === 'string' && set.has(item.workspace)), icons = new Set(list.filter((item) => item.kind === 'pin' && inside(item)).map((item) => iconId(item.id)));
  return list.filter((item) => !inside(item) && !icons.has(item.id));
}

/** One round's look at it. `status(id)`: 'open', 'secured', or null when this computer has no such workspace; `context`: the engine's little file for the section. */
function createApart({ status, context }) {
  const kept = context.load(FILE) || {}, mine = ids(kept.mine), sent = ids(kept.sent), theirs = ids(kept.theirs), lists = () => ({ mine: [...mine], sent: [...sent], theirs: [...theirs] });
  let saved = JSON.stringify(lists()), marks = new Set(), fresh = new Set(), back = new Set(), away = new Set(), hidden = [];

  /** What the account's list and this computer's last copy of it say. */
  function learn(server, base, notes) {
    marks = new Set(server.filter(isApart).map((item) => WS + String(item.id).slice(MARK.length)));
    const spaces = (list) => list.filter((item) => item && item.kind === 'workspace').map((item) => item.id), travels = new Set(spaces(server).filter((id) => !marks.has(id))), had = new Set(spaces([...base, ...notes.map((note) => note.had)]));
    for (const id of travels) { theirs.delete(id); if (status(id) === 'open') mine.delete(id); }
    fresh = new Set([...had, ...sent].filter((id) => status(id) === 'secured'));
    for (const id of fresh) mine.add(id);
    for (const id of marks) if (!mine.has(id) && !theirs.has(id) && status(id)) (status(id) === 'open' ? theirs : mine).add(id); // locked here too, and no list says whose word it was (signed out and in again): its own
    back = new Set([...mine].filter((id) => status(id) === 'open'));
    away = new Set([...marks, ...mine, ...theirs].filter((id) => !back.has(id) && (fresh.has(id) || !travels.has(id))));
    for (const id of sent) if (had.has(id) || (marks.has(id) && !back.has(id))) sent.delete(id); // the last copy has it, or the mark is there again
    for (const id of back) sent.add(id);
    const now = JSON.stringify(lists());
    if (now !== saved) { context.save(FILE, lists()); saved = now; }
  }
  /** This computer's items as they count for the account. What is left out is kept in mind: when a lost race shows that one of these workspaces travels again, the second look must have it, or it would read as deleted here. */
  function view(here) {
    const known = new Set(here.map((item) => item.id)), all = [...here.filter((item) => !isApart(item)), ...hidden.filter((item) => !known.has(item.id))], kept = new Set(without(all, away));
    hidden = [...hidden.filter((item) => !known.has(item.id)), ...all.filter((item) => known.has(item.id) && !kept.has(item))];
    return [...kept, ...[...away].map(mark)];
  }
  /** The same for a list just read. */
  const fromHere = (all) => { hidden = []; return view(all); };
  /** The three lists of a merge (sync-merge.cjs) and the notes (sync-held.cjs), and what is left out of it. */
  function sides({ base, here, server }, notes) {
    learn(server, base, notes);
    const out = new Set([...away, ...back]), still = new Set([...marks].filter((id) => !fresh.has(id) && !back.has(id))), rest = without(server, away), kept = new Set(without(server, still));
    return {
      // the marks are as old as the account's own, so one that is missing there is new here; what stood in such a workspace is no part of the last copy, so its leaving is no deletion anywhere
      lists: { base: [...without(base.filter((item) => !isApart(item)), out), ...server.filter(isApart)], here: view(here), server: rest },
      notes: notes.filter((note) => without([note.had, note.server].filter(Boolean), out).length > 0),
      left: server.filter((item) => !kept.has(item)), // in a workspace that does not travel, from an older Acira: it stays as it is
    };
  }
  return { learn, fromHere, view, sides };
}

module.exports = { createApart, isApart, APART_FILE: FILE };
