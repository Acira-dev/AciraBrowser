'use strict';
// Round 4 (S2), sync: the Favorites and Customize section adapters. Both kinds live in the interface's own storage, so each adapter is a thin wrapper that asks the interface of an open window through the renderer bridge
// (desktop/sync/renderer-bridge.cjs) and checks what comes back with renderer-items.cjs. Both are applied only at launch or on "Sync now" (they move things on screen), and both are OFF: while their constant is false
// (sync-config.cjs) the section says "not available" and is never read, uploaded or applied.
//   read(profileId)        asks the interface for the current items; with no window open the ask ends as `waiting` and nothing else happens
//   apply(profileId, plan) sends the interface {items (the whole merged list, cleaned), changed (ids to write), remove (ids to take away)}; the interface answers {skipped: [ids it could not write]}
// Merge by id (sync-merge.cjs): a tile, the order, the display choices; one record per layout. Both changed: the server's wins.
const { cleanFavorites, cleanCustomize, FAVORITES_MAX } = require('./renderer-items.cjs');
const { favoritesSyncEnabled, customizeSyncEnabled } = require('../sync-config.cjs');

const notAvailable = (section) => async () => { throw Object.assign(new Error(`${section}: not available`), { code: 'not-available' }); };
const idsOf = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === 'string').slice(0, 64) : []);

function createRendererSection({ section, title, kind, enabled, clean, limit }, deps) {
  const renderer = () => { if (!deps.renderer) throw Object.assign(new Error('No interface bridge.'), { code: 'waiting' }); return deps.renderer; };
  const on = () => { try { return enabled(deps.env || process.env) === true; } catch { return false; } };
  const gate = (fn) => (on() ? fn : notAvailable(section));
  return {
    section, title, quiet: false, applied: 'launch', mode: 'merge', limit,
    get available() { return on(); },
    get reason() { return on() ? undefined : 'not turned on in this build'; },
    read: gate(async (profileId) => {
      const value = await renderer().ask({ profileId, kind, op: 'read' });
      return clean(Array.isArray(value) ? value : value && value.items).items;
    }),
    apply: gate(async (profileId, plan) => {
      const whole = clean(plan.items), ids = new Set(whole.items.map((item) => item.id));
      const changed = [...(plan.add || []), ...(plan.change || [])].map((item) => item.id).filter((id) => ids.has(id));
      const skipped = new Set([...(plan.add || []), ...(plan.change || [])].map((item) => item.id).filter((id) => !ids.has(id)));
      const out = await renderer().ask({ profileId, kind, op: 'apply', value: { items: whole.items, changed, remove: idsOf(plan.remove) } });
      for (const id of idsOf(out && out.skipped)) skipped.add(id);
      return { skipped: [...skipped] };
    }),
  };
}

const createFavoritesSection = (deps) => createRendererSection({ section: 'favorites', title: 'Favorites', kind: 'favorites', enabled: favoritesSyncEnabled, clean: cleanFavorites, limit: FAVORITES_MAX + 2 }, deps);
const createCustomizeSection = (deps) => createRendererSection({ section: 'customize', title: 'Customize layouts', kind: 'customize', enabled: customizeSyncEnabled, clean: cleanCustomize, limit: 8 }, deps);

module.exports = { createFavoritesSection, createCustomizeSection };
