'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The import categories that only change the browser's own state (so they join the same import batch, and the same Undo, as bookmarks and history):
// open tabs / pinned tabs / tab groups, and user-added search engines. Called from imports.cjs `run()` with the draft state (`next`) and the batch being built.
// Nothing loads: an imported tab is only state until it is shown (main makes a page for the active tab only).

const { randomUUID } = require('node:crypto');
const { defaultSearchProviders, searchProvidersChoice } = require('../browser-services/search-providers.cjs');
const safeURL = value => { try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u.href : null; } catch { return null; } };

const MAX_IMPORTED_TABS = 300;
const GROUP_COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);

const importedTab = (id, tab, profileId, group, pinned) => ({
  id, title: String(tab.title || new URL(tab.url).hostname).slice(0, 2048), url: tab.url, contentKind: 'web', browserProfileId: profileId, history: [tab.url], historyIndex: 0, profileId: '',
  pinned: Boolean(pinned), group, searchDraft: '', loading: false, favicon: '', canGoBack: false, canGoForward: false, error: null, zoom: 100,
});

/** Open tabs, pinned tabs and tab groups -> the draft state. `sessions` is {windows:[{tabs:[{url,title,pinned,groupKey}]}], groups:[{key,name,color}]} (any browser's reader). */
function applyTabs(next, batch, results, profileId, sessions) {
  batch.tabIds ||= [];
  batch.groupIds ||= [];
  next.tabs ||= [];
  next.tabGroups ||= [];
  const known = new Set(next.tabs.filter(tab => tab.browserProfileId === profileId).map(tab => tab.url));
  const groupInfo = new Map((sessions.groups || []).map(group => [group.key, group]));
  const taken = new Set(next.tabGroups.filter(group => group.browserProfileId === profileId && !group.workspaceId).map(group => group.name));
  const madeGroups = new Map();
  let imported = 0, pinned = 0, duplicates = 0, notWeb = 0, capped = 0;
  const groupFor = key => {
    if (!key) return '';
    if (madeGroups.has(key)) return madeGroups.get(key);
    const info = groupInfo.get(key);
    let name = String(info?.name || 'Group').trim().slice(0, 58) || 'Group';
    if (taken.has(name)) name = name.slice(0, 52) + ' · import';
    for (let n = 2; taken.has(name); n++) name = name.slice(0, 52) + ' ' + n;
    taken.add(name);
    const id = 'group-' + randomUUID();
    next.tabGroups.push({ id, name, color: GROUP_COLORS.has(info?.color) ? info.color : 'grey', collapsed: true, browserProfileId: profileId });
    batch.groupIds.push(id);
    madeGroups.set(key, name);
    return name;
  };
  for (const window of sessions.windows || []) {
    for (const tab of window.tabs || []) {
      const url = safeURL(tab.url);
      if (!url) { notWeb++; continue; }
      if (known.has(url)) { duplicates++; continue; }
      if (batch.tabIds.length >= MAX_IMPORTED_TABS) { capped++; continue; }
      known.add(url);
      const id = 'tab-' + randomUUID(), isPinned = Boolean(tab.pinned);
      next.tabs.push(importedTab(id, { ...tab, url }, profileId, isPinned ? '' : groupFor(tab.groupKey), isPinned));
      batch.tabIds.push(id);
      imported++;
      if (isPinned) pinned++;
    }
  }
  // A group that ended up with no imported tab (all duplicates) is not kept.
  const used = new Set(next.tabs.filter(tab => batch.tabIds.includes(tab.id)).map(tab => tab.group));
  for (const [key, name] of madeGroups) {
    if (used.has(name)) continue;
    const group = next.tabGroups.find(item => batch.groupIds.includes(item.id) && item.name === name);
    if (group) { next.tabGroups = next.tabGroups.filter(item => item.id !== group.id); batch.groupIds = batch.groupIds.filter(id => id !== group.id); }
    madeGroups.delete(key);
  }
  results.push({ category: 'tabs', status: 'imported', count: imported, pinned, groups: madeGroups.size, skipped: duplicates + notWeb + capped, ...(capped ? { capped } : {}) });
}

const slug = text => String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** User-added search engines -> settings.searchProviders (the stock list plus these; the default engine does not change). */
function applySearchEngines(next, batch, results, engines) {
  const current = next.settings.searchProviders;
  const base = current && Array.isArray(current.engines) ? structuredClone(current) : { ...defaultSearchProviders(), defaultId: ['google', 'duckduckgo', 'bing'].includes(next.settings.searchEngine) ? next.settings.searchEngine : 'google' };
  const ids = new Set(base.engines.map(engine => engine.id)), keywords = new Set(base.engines.map(engine => engine.keyword).filter(Boolean)), templates = new Set(base.engines.map(engine => engine.template));
  let added = 0, skipped = 0;
  const list = [...base.engines];
  for (const engine of engines) {
    if (list.length >= 30 || templates.has(engine.template)) { skipped++; continue; }
    let id = /^[a-z]/.test(slug(engine.name)) ? slug(engine.name) : 'engine-' + slug(engine.name);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) id = 'imported';
    for (let n = 2; ids.has(id); n++) id = id.slice(0, 58) + '-' + n;
    const keyword = engine.keyword && !keywords.has(engine.keyword) && /^[a-z0-9][a-z0-9_-]{0,23}$/.test(engine.keyword) ? engine.keyword : '';
    const candidate = { id, name: String(engine.name).slice(0, 80), keyword, template: engine.template };
    try { searchProvidersChoice({ defaultId: base.defaultId, engines: [...list, candidate] }); } catch { skipped++; continue; }
    list.push(candidate); ids.add(id); templates.add(candidate.template); if (keyword) keywords.add(keyword); added++;
  }
  if (added) {
    batch.previousSearchProviders = current ? structuredClone(current) : null;
    const value = searchProvidersChoice({ defaultId: base.defaultId, engines: list });
    next.settings.searchProviders = value;
    batch.importedSearchProviders = structuredClone(value);
  }
  results.push({ category: 'searchEngines', status: 'imported', count: added, skipped });
}

/** What Undo must put back in state that `run()` changed beyond bookmarks, history and the batch's tabs/groups. Only a setting the person has not changed since is restored. */
function undoExtras(next, batch) {
  if (batch.importedSearchProviders) {
    const same = JSON.stringify(next.settings.searchProviders) === JSON.stringify(batch.importedSearchProviders);
    if (same) { if (batch.previousSearchProviders) next.settings.searchProviders = batch.previousSearchProviders; else delete next.settings.searchProviders; }
  }
}

function applyExtras(next, batch, results, profileId, extras, categories) {
  if (!extras || typeof extras !== 'object') return;
  if (categories.includes('tabs') && extras.tabs) {
    try { applyTabs(next, batch, results, profileId, extras.tabs); } catch (error) { results.push({ category: 'tabs', status: 'failed', error: 'Couldn’t add the open tabs. Try again.' }); }
  }
  if (categories.includes('searchEngines') && Array.isArray(extras.searchEngines)) {
    try { applySearchEngines(next, batch, results, extras.searchEngines); } catch { results.push({ category: 'searchEngines', status: 'failed', error: 'Couldn’t add the search engines. Try again.' }); }
  }
}

module.exports = { applyExtras, applyTabs, applySearchEngines, undoExtras, MAX_IMPORTED_TABS };
