'use strict';
// Launch plan, sync: the list of installed extensions (in the background, OFFER ONLY). Each computer uploads only ITS OWN list, one package per computer (`part` is the computer's id), like the list of open tabs: there is
// nothing to merge, and an extension removed on one computer is never "removed" from another. The other computers' lists are read and what is installed there and not here is OFFERED (the interface says "also on your
// other computers"); nothing is ever installed or removed by sync. Items: {id: <extension id>, name, enabled, pinned}.
const { build, sorted } = require('./common.cjs');
const { CAPS } = require('../../transfer/inventory.cjs');

function createExtensionsSection(deps) {
  async function read(profileId) {
    if (!deps.stores?.extensions) return [];
    const payload = await build(deps, profileId, ['extensions'], { extensions: deps.stores.extensions });
    return sorted((payload.extensions || []).map((item) => ({ id: item.id, name: item.name, enabled: item.enabled !== false, pinned: item.pinned === true })));
  }
  return {
    section: 'extensions', title: 'Extensions', available: true, quiet: true, applied: 'background', mode: 'own-part', limit: CAPS.extensions,
    read,
    /** `others`: [{part, items}] (the lists of the other computers). The offers: what they have installed and this computer has not, once each, in a plain order. */
    async offers(profileId, others) {
      const have = new Set((await read(profileId)).map((item) => item.id)), seen = new Map();
      for (const list of others) for (const item of Array.isArray(list.items) ? list.items : []) if (item && typeof item.id === 'string' && /^[a-p]{32}$/.test(item.id) && !have.has(item.id) && !seen.has(item.id)) seen.set(item.id, { id: item.id, name: String(item.name || '').slice(0, 120) });
      return sorted([...seen.values()]);
    },
    async apply() { return { skipped: [] }; }, // offer only: nothing is installed or removed
  };
}

module.exports = { createExtensionsSection };
