'use strict';
// Launch plan, sync: the bookmarks section (applied in the background, nothing on screen moves). Items are the transfer feature's bookmark rows, ids kept:
//   {id, parentId, title, url?, position, createdAt}        a folder has no url
// Read through the transfer's own builder; incoming rows are cleaned by the transfer's own validator. A removed folder takes nothing with it that was not removed too: rows whose folder is gone go to
// the top level; a loop made by two computers moving folders into each other is cut at its smallest id. A bookmark of another profile with the same id is never touched.
// On a first sync, bookmarks with the same address in the same folder, and folders with the same name in the same place, are joined into one (the server's ids win).
const { build, clean, change, isMine, ordinary, sorted } = require('./common.cjs');
const payloads = require('../../transfer/payload.cjs');
const { keepBothByAddress } = require('../sync-merge.cjs');
const { CAPS } = require('../../transfer/inventory.cjs');

const rowOf = (node) => ({ id: node.id, parentId: node.parentId ?? null, title: node.title, ...(node.url ? { url: node.url } : {}), position: Number.isFinite(node.position) ? node.position : 0, createdAt: Number.isFinite(node.createdAt) ? node.createdAt : 0, ...(node.url && node.personOnly === true ? { personOnly: true } : {}) }); // PAY15A: saved in a payment or sign-in tab: the agent on the other computer may not find it either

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
    lasting: 'personOnly', // a payment or sign-in page's mark: only the person's own hand ends it, never a row that comes back without it (sync-merge.cjs lastingMark)
    async read(profileId) {
      const payload = await build(deps, profileId, ['bookmarks']);
      return sorted((payload.bookmarks || []).filter((node) => !node.url || payloads.webUrl(node.url)).map(rowOf));
    },
    /** First sync: the server's id for an item that is the same bookmark (same address, same folder) or the same folder (same name, same place). */
    join(here, server) {
      const key = (item, parent) => `${parent ?? ''}\0${item.url ? 'u:' + item.url : 'f:' + item.title}`;
      const taken = new Map(server.map((item) => [key(item, item.parentId), item.id]));
      const claimed = new Set(), idMap = new Map();
      for (const item of byDepth(here)) {
        const parent = item.parentId ? idMap.get(item.parentId) ?? item.parentId : null;
        const found = taken.get(key(item, parent));
        if (found && !claimed.has(found) && found !== item.id) { claimed.add(found); idMap.set(item.id, found); }
      }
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
      change(deps, (next) => {
        const nodes = next.bookmarkNodes, byId = new Map(nodes.map((node) => [node.id, node]));
        const marked = new Set(nodes.filter((node) => node.browserProfileId === profileId && node.url && node.personOnly === true).map((node) => node.url)); // the mark belongs to the address: a row that replaces a marked one (deleted there and made anew) takes it
        for (const id of removing) { const node = byId.get(id); if (node && node.browserProfileId === profileId) { nodes.splice(nodes.indexOf(node), 1); byId.delete(id); } }
        for (const row of accepted.values()) {
          const old = byId.get(row.id);
          if (old && old.browserProfileId !== profileId) { skipped.push(row.id); continue; } // another profile's bookmark: never touched
          if (old) { Object.assign(old, { parentId: row.parentId, title: row.title, position: row.position, createdAt: row.createdAt }); if (row.personOnly) old.personOnly = true; else if (old.url !== row.url) delete old.personOnly; if (row.url) old.url = row.url; else delete old.url; }
          else { const node = { id: row.id, browserProfileId: profileId, parentId: row.parentId, title: row.title, ...(row.url ? { url: row.url } : {}), position: row.position, createdAt: row.createdAt, ...(row.personOnly ? { personOnly: true } : {}) }; nodes.push(node); byId.set(node.id, node); }
        }
        for (const node of nodes) if (node.browserProfileId === profileId && marked.has(node.url)) node.personOnly = true;
        // a row whose folder is gone goes to the top level; a loop is cut at its smallest id
        const mine = nodes.filter(isMine(profileId)), have = new Set(mine.map((node) => node.id));
        for (const node of mine) if (node.parentId && !have.has(node.parentId)) node.parentId = null;
        const mineById = new Map(mine.map((node) => [node.id, node]));
        for (const node of [...mine].sort((a, b) => (a.id < b.id ? -1 : 1))) {
          const seen = new Set([node.id]);
          for (let at = mineById.get(node.parentId); at; at = mineById.get(at.parentId)) { if (seen.has(at.id)) { if (at.id === node.id) node.parentId = null; break; } seen.add(at.id); }
        }
        next.bookmarks = [...new Set(nodes.filter((node) => node.browserProfileId === profileId && node.url).map((node) => node.url))];
      });
      return { skipped };
    },
  };
}

module.exports = { createBookmarksSection };
