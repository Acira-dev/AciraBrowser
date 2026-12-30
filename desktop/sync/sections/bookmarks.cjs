'use strict';
// Launch plan, sync: the bookmarks section (applied in the background, nothing on screen moves). Items are the transfer feature's bookmark rows, ids kept:
//   {id, parentId, title, url?, position, createdAt, personOnly?, tor?}        a folder has no url; the two marks are `true` or not there
// Read through the transfer's own builder; incoming rows are cleaned by the transfer's own validator. A removed folder takes nothing with it that was not removed too: rows whose folder is gone go to
// the top level; a loop made by two computers moving folders into each other is cut at its smallest id. A bookmark of another profile with the same id is never touched.
// On a first sync, bookmarks with the same address in the same folder, and folders with the same name in the same place, are joined into one (the server's ids win).
// 15.1, `tor`: a bookmark saved from a Tor tab. It opens in a Tor tab, and it is another bookmark than an ordinary one of the same page. The mark is the bookmark's for good (nobody can take it off, only delete the bookmark), so a row that
// comes without it says nothing: Beta 15 drops the word from every row it takes, and every account was written that way until now.
const { build, clean, change, isMine, ordinary, sorted } = require('./common.cjs');
const payloads = require('../../transfer/payload.cjs');
const { keepBothByAddress, same } = require('../sync-merge.cjs');
const { CAPS } = require('../../transfer/inventory.cjs');

const rowOf = (node) => ({ id: node.id, parentId: node.parentId ?? null, title: node.title, ...(node.url ? { url: node.url } : {}), position: Number.isFinite(node.position) ? node.position : 0, createdAt: Number.isFinite(node.createdAt) ? node.createdAt : 0, ...(node.url && node.personOnly === true ? { personOnly: true } : {}), ...(node.url && node.tor === true ? { tor: true } : {}) }); // PAY15A: saved in a payment or sign-in tab: the agent on the other computer may not find it either

/** Parents before children, so a join can map a folder before the rows inside it. */
function byDepth(items) {
  const byId = new Map(items.map((item) => [item.id, item])), depth = new Map();
  const of = (item, guard = 0) => { if (depth.has(item.id)) return depth.get(item.id); const parent = item.parentId && byId.get(item.parentId); const d = !parent || guard > 64 ? 0 : of(parent, guard + 1) + 1; depth.set(item.id, d); return d; };
  return [...items].sort((a, b) => of(a) - of(b) || a.position - b.position || (a.id < b.id ? -1 : 1));
}

function createBookmarksSection(deps) {
  return {
    section: 'bookmarks', title: 'Bookmarks', available: true, quiet: true, applied: 'background', mode: 'merge', limit: CAPS.bookmarks,
    keepBoth: keepBothByAddress,
    lasting: [
      { field: 'personOnly' }, // a payment or sign-in page's mark: only the person's own hand ends it, never a row that comes back without it (sync-merge.cjs lastingMarks)
      { field: 'tor', ofItem: true, again: true }, // a Tor bookmark: whatever its address; said again to an account that lacks it at every start, so a computer that comes to 15.1 later than this one hears it too
    ],
    cut: (profileId) => (deps.getState().bookmarkNodes || []).filter(isMine(profileId)).length > CAPS.bookmarks,
    async read(profileId) {
      const payload = await build(deps, profileId, ['bookmarks']);
      return sorted((payload.bookmarks || []).filter((node) => !node.url || payloads.webUrl(node.url)).map(rowOf));
    },
    /** First sync: the server's id for an item that is the same bookmark (same address, same folder, both Tor or both not) or the same folder (same name, same place). */
    join(here, server) {
      const key = (item, parent, tor = item.tor) => `${parent ?? ''}\0${item.url ? (tor ? 't:' : 'u:') + item.url : 'f:' + item.title}`;
      const taken = new Map(server.map((item) => [key(item, item.parentId), item.id])), left = [];
      const claimed = new Set(), idMap = new Map();
      for (const item of byDepth(here)) {
        const parent = item.parentId ? idMap.get(item.parentId) ?? item.parentId : null;
        const found = taken.get(key(item, parent));
        if (found && !claimed.has(found) && found !== item.id) { claimed.add(found); idMap.set(item.id, found); }
        if (!found && item.url && item.tor) left.push([item, key(item, parent, false)]);
      }
      // a Tor bookmark here and a row of the same page that says nothing of Tor and is nobody else's here: it may be the same one, written before the mark traveled. One bookmark, and it stays a Tor one
      const mine = new Set(here.map((item) => item.id)), there = new Set(server.map((item) => item.id));
      for (const [item, plain] of left) { const found = taken.get(plain); if (found && !claimed.has(found) && !mine.has(found) && !there.has(item.id)) { claimed.add(found); idMap.set(item.id, found); } }
      return { idMap, items: here.map((item) => ({ ...item, id: idMap.get(item.id) ?? item.id, parentId: item.parentId ? idMap.get(item.parentId) ?? item.parentId : null })) };
    },
    rekey(profileId, idMap) {
      if (!idMap.size) return;
      change(deps, (next) => {
        const mine = next.bookmarkNodes.filter(isMine(profileId)), ids = new Set(next.bookmarkNodes.map((node) => node.id)), renamed = new Map();
        for (const node of mine) { const to = idMap.get(node.id); if (to && !ids.has(to)) { renamed.set(node.id, to); node.id = to; } }
        for (const node of mine) if (node.parentId && renamed.has(node.parentId)) node.parentId = renamed.get(node.parentId);
      });
    },
    async apply(profileId, plan) {
      const wanted = [...(plan.add || []), ...(plan.change || [])], removing = new Set(plan.remove || []);
      const accepted = new Map(clean({ bookmarks: wanted }).bookmarks?.map((row) => [row.id, row]) || []);
      const skipped = wanted.filter((item) => !accepted.has(item.id)).map((item) => item.id);
      if (!ordinary(deps.getState(), profileId)) return { skipped: wanted.map((item) => item.id) };
      // 15.1 (sync-held.cjs): a row the checks had to change, and a row whose folder is in the account but could not be made here, are here in another form: that form never takes the account's place
      const whole = new Set((plan.items || []).map((item) => item.id));
      for (const item of wanted) if (accepted.has(item.id) && !same(accepted.get(item.id), item)) skipped.push(item.id);
      change(deps, (next) => {
        const nodes = next.bookmarkNodes, byId = new Map(nodes.map((node) => [node.id, node]));
        const marked = new Set(nodes.filter((node) => node.browserProfileId === profileId && node.url && node.personOnly === true).map((node) => node.url)); // the mark belongs to the address: a row that replaces a marked one (deleted there and made anew) takes it
        for (const id of removing) { const node = byId.get(id); if (node && node.browserProfileId === profileId) { nodes.splice(nodes.indexOf(node), 1); byId.delete(id); } }
        for (const row of accepted.values()) {
          const old = byId.get(row.id);
          if (old && old.browserProfileId !== profileId) { skipped.push(row.id); continue; } // another profile's bookmark: never touched
          if (old) { Object.assign(old, { parentId: row.parentId, title: row.title, position: row.position, createdAt: row.createdAt }); if (row.personOnly) old.personOnly = true; else if (old.url !== row.url) delete old.personOnly; if (row.tor) old.tor = true; if (row.url) old.url = row.url; else delete old.url; }
          else { const node = { id: row.id, browserProfileId: profileId, parentId: row.parentId, title: row.title, ...(row.url ? { url: row.url } : {}), position: row.position, createdAt: row.createdAt, ...(row.personOnly ? { personOnly: true } : {}), ...(row.tor ? { tor: true } : {}) }; nodes.push(node); byId.set(node.id, node); }
        }
        for (const node of nodes) if (node.browserProfileId === profileId && marked.has(node.url)) node.personOnly = true;
        // a row whose folder is gone goes to the top level; a loop is cut at its smallest id
        const mine = nodes.filter(isMine(profileId)), have = new Set(mine.map((node) => node.id));
        for (const node of mine) if (node.parentId && !have.has(node.parentId)) { if (whole.has(node.parentId)) skipped.push(node.id); node.parentId = null; }
        const mineById = new Map(mine.map((node) => [node.id, node]));
        for (const node of [...mine].sort((a, b) => (a.id < b.id ? -1 : 1))) {
          const seen = new Set([node.id]);
          for (let at = mineById.get(node.parentId); at; at = mineById.get(at.parentId)) { if (seen.has(at.id)) { if (at.id === node.id) node.parentId = null; break; } seen.add(at.id); }
        }
        next.bookmarks = [...new Set(nodes.filter((node) => node.browserProfileId === profileId && node.url && !node.tor).map((node) => node.url))]; // the ordinary ones, as the reducer keeps it
      });
      return { skipped };
    },
  };
}

module.exports = { createBookmarksSection };
