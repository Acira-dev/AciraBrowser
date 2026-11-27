'use strict';
// Launch plan, sync: the look and the settings sections (applied at launch or on "Sync now": they change what is on screen). Only the portable keys the transfer feature's inventory lists
// (desktop/transfer/inventory.cjs) travel, read through the transfer's own builder, and a value comes back through the same checks a transfer makes:
//   look      LOOK_ROW_SETTINGS (theme, colours, glass, layout, motion, ...), and the profile's own Light/Dark and colours (13.6)
//   settings  BEHAVIOUR_SETTINGS and SEARCH_SETTINGS (search engines and suggestions among them), the profile's own search choice, and the keyboard shortcuts (written as `Mod+...`, so Cmd and Ctrl map per system)
// Never: `language` (never switched silently), `spaces` (the Spaces mode changes how the whole window works), the keys of NEVER_SETTINGS. A value the settings check refuses is skipped. The changes the transfer holds back until
// a person ticks them (what you type or a picture leaving for another place, another search engine) are skipped here too: the value stays as this computer has it and the section says "needs your OK".
// Items: {id:'setting:<key>', value} | {id:'shortcut:<command>', accelerators} | {id:'profile:look', value} | {id:'profile:search', value}.
const { build, clean, sorted, ordinary } = require('./common.cjs');
const inventory = require('../../transfer/inventory.cjs');
const payloads = require('../../transfer/payload.cjs');

const SETTING = 'setting:', SHORTCUT = 'shortcut:', PROFILE_LOOK = 'profile:look', PROFILE_SEARCH = 'profile:search';
const SKIP_KEYS = new Set(['language', 'spaces']);
const KEYS = {
  look: inventory.LOOK_ROW_SETTINGS.filter((key) => !SKIP_KEYS.has(key)),
  settings: [...inventory.BEHAVIOUR_SETTINGS, ...inventory.SEARCH_SETTINGS].filter((key) => !SKIP_KEYS.has(key)),
};

function createSettingsSection(deps, section) {
  const keys = new Set(KEYS[section]);
  const isLook = section === 'look';

  async function read(profileId) {
    const stores = !isLook && deps.stores?.shortcuts ? { shortcuts: deps.stores.shortcuts } : {};
    const payload = await build(deps, profileId, [section], stores);
    const items = [];
    for (const [key, value] of Object.entries(payload.settings || {})) if (keys.has(key) && value !== undefined) items.push({ id: SETTING + key, value: structuredClone(value) });
    for (const [id, accelerators] of Object.entries(payload.shortcuts?.bindings || {})) if (!isLook) items.push({ id: SHORTCUT + id, accelerators: [...accelerators] });
    const own = payload.profile?.settings;
    if (isLook && own?.appearance) items.push({ id: PROFILE_LOOK, value: { appearance: own.appearance, ...(own.look ? { look: structuredClone(own.look) } : {}) } });
    if (!isLook && (own?.searchEngine || own?.searchProviderId)) items.push({ id: PROFILE_SEARCH, value: { ...(own.searchEngine ? { searchEngine: own.searchEngine } : {}), ...(own.searchProviderId ? { searchProviderId: own.searchProviderId } : {}) } });
    return sorted(items);
  }

  /** The keys the transfer's own safety rule holds back, from the values about to be written. */
  function held(profileId, patch) {
    const state = deps.getState();
    const lines = payloads.safetyLines({ settings: patch }, { settings: { engineSuggestions: state.settings.engineSuggestions, engineSuggestionsAddress: state.settings.engineSuggestionsAddress, imageSearchCustom: state.settings.imageSearchCustom }, searchEngineIds: deps.searchEngineIds ? deps.searchEngineIds(profileId) : [] });
    const blocked = new Set();
    for (const line of lines) {
      if (line.id === 'suggest') blocked.add('engineSuggestions');
      if (line.id === 'suggest:custom') { blocked.add('engineSuggestionsAddress'); if (patch.engineSuggestionsFrom === 'custom') blocked.add('engineSuggestionsFrom'); }
      if (line.id === 'imageSearch:custom') { blocked.add('imageSearchCustom'); blocked.add('imageSearchCustomPost'); if (patch.imageSearch === 'custom') blocked.add('imageSearch'); }
      if (line.id.startsWith('search:')) blocked.add('searchProviders');
    }
    return blocked;
  }

  async function apply(profileId, plan) {
    const wanted = [...(plan.add || []), ...(plan.change || [])];
    if (!ordinary(deps.getState(), profileId)) return { skipped: wanted.map((item) => item.id) };
    const skipped = [], patch = {}, shortcuts = {};
    for (const item of wanted) {
      if (item.id.startsWith(SETTING) && keys.has(item.id.slice(SETTING.length)) && item.value !== undefined) {
        const key = item.id.slice(SETTING.length);
        try { deps.validateSettings?.({ [key]: item.value }); patch[key] = structuredClone(item.value); } catch { skipped.push(item.id); }
      } else if (item.id.startsWith(SHORTCUT) && !isLook && Array.isArray(item.accelerators)) shortcuts[item.id.slice(SHORTCUT.length)] = item.accelerators;
      else if (item.id !== PROFILE_LOOK && item.id !== PROFILE_SEARCH) skipped.push(item.id);
    }
    // what the transfer would hold back until it is ticked stays as it is here
    for (const key of held(profileId, patch)) if (key in patch) { delete patch[key]; skipped.push(SETTING + key); }
    // the whole search choice is checked by the transfer's own rule (a search provider list is cleaned engine by engine)
    if (patch.searchProviders !== undefined && patch.searchProviders !== null && deps.searchProvidersChoice) { try { patch.searchProviders = deps.searchProvidersChoice(patch.searchProviders); } catch { delete patch.searchProviders; skipped.push(SETTING + 'searchProviders'); } }
    if (Object.keys(patch).length) deps.dispatch({ type: 'settings.update', patch });
    if (Object.keys(shortcuts).length && deps.stores?.shortcuts) { try { deps.stores.shortcuts.apply({ version: 1, app: 'acira-browser', bindings: shortcuts }); } catch { for (const id of Object.keys(shortcuts)) skipped.push(SHORTCUT + id); } }
    else for (const id of Object.keys(shortcuts)) skipped.push(SHORTCUT + id);
    for (const id of plan.remove || []) if (id.startsWith(SHORTCUT) && deps.stores?.shortcuts?.reset) { try { deps.stores.shortcuts.reset(id.slice(SHORTCUT.length)); } catch { skipped.push(id); } }
    // the profile's own look and search choice
    for (const item of wanted.filter((entry) => entry.id === PROFILE_LOOK || entry.id === PROFILE_SEARCH)) {
      const own = clean({ profile: { name: 'x', settings: item.value } }).profile?.settings;
      const patchOwn = item.id === PROFILE_LOOK ? (own?.appearance ? { appearance: own.appearance, ...(own.look ? { look: own.look } : {}) } : null) : (own && (own.searchEngine || own.searchProviderId) ? { ...(own.searchEngine ? { searchEngine: own.searchEngine } : {}), ...(own.searchProviderId ? { searchProviderId: own.searchProviderId } : {}) } : null);
      if (patchOwn) deps.dispatch({ type: 'browser.profile.settings', id: profileId, patch: patchOwn }); else skipped.push(item.id);
    }
    return { skipped: [...new Set(skipped)] };
  }

  return {
    section, title: isLook ? 'Look' : 'Settings, search engines and shortcuts', available: true, quiet: false, applied: 'launch', mode: 'merge', limit: 600,
    read, apply,
  };
}

module.exports = { createSettingsSection, KEYS };
