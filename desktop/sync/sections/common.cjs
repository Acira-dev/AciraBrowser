'use strict';
// Launch plan, sync: what every section adapter shares. An adapter is
//   { section, title, available, quiet, applied: 'background' | 'launch', mode: 'merge' | 'own-part', limit,
//     read(profileId) -> Promise<items[]>                     the items of this profile, built by the transfer feature's own builders (desktop/transfer/payload.cjs buildPayload), so the list of what may
//                                                             leave a computer stays in one place; items keep their ids
//     apply(profileId, plan) -> Promise<{skipped: string[]}>  plan = {items (the whole merged list), add, change, remove (ids)}; ids the adapter could not apply, or only in part (a refused or invalid item, an order that names what is not here), are `skipped`: they stay in the account (sync-held.cjs)
//     cut?(profileId) -> boolean                               is there more here than `read` can carry? Then the section stops, since what is cut off would read as removed
//     join?(here, server) -> {items, idMap}                   first sync only: items that mean the same thing on both computers become one (the server's id wins)
//     rekey?(profileId, idMap)                                 gives the local items the ids `join` chose
//     apart?(profileId, context) -> {learn, fromHere, view, sides}       what this computer has but does not send, and why (Spaces: one that was locked on some computer, apart.cjs)
//     keepBoth?(here, server) -> items[]                      the merge's keep-both rule
//     place?: string                                           the field that says where an item stands in its row (Spaces: `order`); it is merged apart from what the item is (sync-places.cjs)
//   }
// Every adapter is built over `deps` (what main hands the transfer feature): { getState, commit, dispatch, database, stores, validateSettings, app, now, randomUUID }.
// Incoming items are UNTRUSTED (a damaged or hostile package): they go through the transfer feature's own validator (validatePayload) before anything is written.
// Never synced: private and Tor tabs, locked (secured) Spaces and what is in them, cookies, extension data, downloads, window positions.
const payloads = require('../../transfer/payload.cjs');
const inventory = require('../../transfer/inventory.cjs');

const rowsOf = (names) => Object.fromEntries(inventory.ROWS.map((row) => [row, names.includes(row)]));

/** The transfer builder, asked for some rows only. `stores` is what those rows read besides the state (none for bookmarks, Spaces and settings). */
async function build(deps, profileId, rows, stores = {}) {
  const { payload } = await payloads.buildPayload({ getState: deps.getState, database: deps.database, app: deps.app || { version: '', platform: process.platform }, stores, now: deps.now }, { profileId, include: rowsOf(rows), historyDays: 0, ui: {}, passwords: false });
  return payload;
}

/** The transfer validator on a made-up payload that holds only `fields`; returns the cleaned payload (or {} when it refuses). */
function clean(fields, context = {}) {
  const checked = payloads.validatePayload({ format: payloads.FORMAT, version: payloads.VERSION, minReader: 2, createdAt: new Date(0).toISOString(), ...fields }, context);
  return checked.status === 'ok' ? checked.payload : {};
}

/** One change of the window's state, in one database transaction, as the transfer's apply does it (a draft, then commit). Returns what `mutate` returns. */
function change(deps, mutate) {
  let out;
  deps.database.transaction(() => {
    const next = structuredClone(deps.getState());
    out = mutate(next);
    next.revision = (next.revision || 0) + 1;
    deps.commit(next);
  });
  return out;
}

const isMine = (profileId) => (item) => item.browserProfileId === profileId;
/** The ordinary profile (never a private or Tor one) or null. */
const ordinary = (state, profileId) => (state.browserProfiles || []).find((item) => item.id === profileId && !item.private && !item.tor) || null;
const sorted = (items) => [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
/** A plan the service made from the merge: the pieces an adapter needs. */
const planIds = (plan) => ({ add: plan.add || [], change: plan.change || [], remove: plan.remove || [] });

module.exports = { build, clean, change, isMine, ordinary, sorted, planIds, rowsOf };
