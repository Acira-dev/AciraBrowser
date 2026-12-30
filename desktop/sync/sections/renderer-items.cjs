'use strict';
// Round 4 (S2), sync: what the two interface-owned kinds, Favorites and Customize, carry, and the checks every item passes in main. PURE: no Electron, no files.
// The interface's own storage (the renderer's localStorage) is read and written by src/ui/syncPrefs.ts; main never sees a key name, only these items. Everything that comes back from the interface, and everything that
// comes from another computer's package, is UNTRUSTED here: an item that does not pass is dropped (and counted as skipped), never repaired into something else.
//
//   FAVORITES   {id:'app:<id>', url, title, icon?}      one tile; `icon` only when the person chose that picture themselves (`iconChosen` in the interface), a picture the browser took from the site is fetched again on each
//                                                      computer and never travels; at most 24 tiles (the same cap the interface keeps)
//               {id:'order', ids:['app:<id>', ...]}     the tiles' order (one item, so a move is one change)
//               {id:'display', hidden?, place?, limit?} the Favorites' own display choices (hidden, 'bottom', how many show before the stack); present only while one differs from its default
//   FAVORITE-ICONS (15.1)  {id:'own:<address>', own}  the icon the person gave the tile with this address (src/runtime/ownIcon.ts; '' = back to the site's). A list of its own, under the Favorites switch: an Acira from before own
//                                                      icons drops a tile with a field it does not know and stops at 26 Favorites items, and a list it does not know it never touches. An address that is not in it says nothing
//   CUSTOMIZE   {id:'toolbar', items:[{id, visible}]}                          the toolbar buttons and their order
//               {id:'menu', main:[ids], more:[ids], hidden:[ids]}              the three-dots menu's layout
//               {id:'rail', tabs, newTabsTop, newTabsTopChosen, folders}       the sidebar's list choices
//               {id:'rail-sections', order, hidden, shelfHidden?, edges?}      which sidebar sections show and where
//               {id:'newtab', modules, artwork, artStyle, daily, perTab, hourly, collection, rotation, picks, caption, frequent, shortcuts}   the New Tab page's portable choices
// Never in Customize: a video wallpaper, the "own pictures" choice, a personal picture's id, the random seed of a collection, the folded state of a sidebar section: anything that belongs to this computer or flips on every click.

const { keptOwnIcon } = require('../../runtime.cjs');

const FAVORITES_MAX = 24;
const MAX_ITEMS_BYTES = 3 * 1024 * 1024;
const ICON = /^data:image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const ICON_MAX = 96 * 1024;
const APP_ID = /^app:[A-Za-z0-9_.-]{1,80}$/;
const WORD = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const SECTION_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const STACK_LIMITS = [6, 9, 12, 16, 20, 'all'];

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null);
const list = (value, max, test) => (Array.isArray(value) && value.length <= max && value.every((entry) => typeof entry === 'string' && test(entry)) ? [...value] : null);
const only = (item, names) => Object.keys(item).every((key) => names.includes(key));

/** A web address (or Acira's own page) as the favorites store keeps it: no credentials, at most 2048 characters. */
function addressOf(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /[\u0000- ]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'acira:') return url.href;
    if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------------------- favorites
function cleanApp(item) {
  if (!only(item, ['id', 'url', 'title', 'icon']) || typeof item.id !== 'string' || !APP_ID.test(item.id)) return null;
  const url = addressOf(item.url), title = text(item.title, 80);
  if (!url || title === null) return null;
  const out = { id: item.id, url, title: title.trim() || hostOf(url) };
  if (item.icon !== undefined) { if (typeof item.icon !== 'string' || item.icon.length > ICON_MAX || !ICON.test(item.icon)) return null; out.icon = item.icon; }
  return out;
}
function cleanOrder(item) {
  const ids = only(item, ['id', 'ids']) ? list(item.ids, FAVORITES_MAX, (id) => APP_ID.test(id)) : null;
  return ids && new Set(ids).size === ids.length ? { id: 'order', ids } : null;
}
function cleanDisplay(item) {
  if (!only(item, ['id', 'hidden', 'place', 'limit'])) return null;
  const out = { id: 'display' };
  if (item.hidden !== undefined) { if (item.hidden !== true) return null; out.hidden = true; }
  if (item.place !== undefined) { if (item.place !== 'bottom') return null; out.place = 'bottom'; }
  if (item.limit !== undefined) { if (!STACK_LIMITS.includes(item.limit) || item.limit === 12) return null; out.limit = item.limit; }
  return Object.keys(out).length > 1 ? out : null;
}
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '') || url; } catch { return url; } };

/** Cleans a Favorites list. Returns {items, dropped: ids that did not pass or came over the cap}. A tile seen twice keeps its first row; the order item is cut to the tiles that exist. */
function cleanFavorites(input) {
  const out = [], dropped = [], seen = new Set();
  let order = null, display = null, apps = 0;
  for (const raw of Array.isArray(input) ? input : []) {
    if (!isObject(raw) || typeof raw.id !== 'string') { dropped.push(String(isObject(raw) ? raw.id : raw).slice(0, 40)); continue; }
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    let item = null;
    if (raw.id === 'order') item = cleanOrder(raw);
    else if (raw.id === 'display') item = cleanDisplay(raw);
    else if (raw.id.startsWith('app:')) { item = apps < FAVORITES_MAX ? cleanApp(raw) : null; if (item) apps += 1; }
    if (!item) { dropped.push(raw.id.slice(0, 90)); continue; }
    if (item.id === 'order') order = item; else if (item.id === 'display') display = item; else out.push(item);
  }
  const have = new Set(out.map((item) => item.id));
  if (order) { const ids = order.ids.filter((id) => have.has(id)); if (ids.length) out.push({ id: 'order', ids }); }
  if (display) out.push(display);
  return { items: out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), dropped };
}

const OWN = 'own:', FAVORITE_ICONS_MAX = 4 * FAVORITES_MAX; // several computers' tiles together
/** Cleans the tiles' own icons: each address once. Returns {items, dropped}. */
function cleanFavoriteIcons(input) {
  const out = [], dropped = [], seen = new Set();
  for (const raw of Array.isArray(input) ? input : []) {
    const id = isObject(raw) && typeof raw.id === 'string' ? raw.id : '';
    if (seen.has(id)) continue;
    seen.add(id);
    const url = id.startsWith(OWN) ? id.slice(OWN.length) : '';
    if (url && only(raw, ['id', 'own']) && addressOf(url) === url && keptOwnIcon(raw.own) && out.length < FAVORITE_ICONS_MAX) out.push({ id, own: raw.own }); else dropped.push(id.slice(0, 90));
  }
  return { items: out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), dropped };
}

// ---------------------------------------------------------------------------------------------------------------- customize
function cleanToolbar(item) {
  if (!only(item, ['id', 'items']) || !Array.isArray(item.items) || item.items.length > 32) return null;
  const seen = new Set(), items = [];
  for (const entry of item.items) {
    if (!isObject(entry) || !only(entry, ['id', 'visible']) || typeof entry.id !== 'string' || !WORD.test(entry.id) || typeof entry.visible !== 'boolean' || seen.has(entry.id)) return null;
    seen.add(entry.id); items.push({ id: entry.id, visible: entry.visible });
  }
  return { id: 'toolbar', items };
}
function cleanMenu(item) {
  if (!only(item, ['id', 'main', 'more', 'hidden'])) return null;
  const main = list(item.main, 64, (id) => WORD.test(id)), more = list(item.more, 64, (id) => WORD.test(id)), hidden = list(item.hidden, 64, (id) => WORD.test(id));
  if (!main || !more || !hidden || new Set([...main, ...more, ...hidden]).size !== main.length + more.length + hidden.length) return null;
  return { id: 'menu', main, more, hidden };
}
function cleanRail(item) {
  if (!only(item, ['id', 'tabs', 'newTabsTop', 'newTabsTopChosen', 'folders'])) return null;
  if (typeof item.tabs !== 'boolean' || typeof item.newTabsTop !== 'boolean' || typeof item.newTabsTopChosen !== 'boolean' || !['mixed', 'above', 'below'].includes(item.folders)) return null;
  return { id: 'rail', tabs: item.tabs, newTabsTop: item.newTabsTop, newTabsTopChosen: item.newTabsTopChosen, folders: item.folders };
}
function cleanRailSections(item) {
  if (!only(item, ['id', 'order', 'hidden', 'shelfHidden', 'edges'])) return null;
  const order = list(item.order, 32, (id) => SECTION_ID.test(id)), hidden = list(item.hidden, 32, (id) => SECTION_ID.test(id));
  if (!order || !hidden) return null;
  const out = { id: 'rail-sections', order, hidden };
  if (item.shelfHidden !== undefined) { const shelf = list(item.shelfHidden, 32, (id) => SECTION_ID.test(id)); if (!shelf) return null; out.shelfHidden = shelf; }
  if (item.edges !== undefined) {
    if (!isObject(item.edges) || !only(item.edges, ['top', 'bottom'])) return null;
    const top = list(item.edges.top, 32, (id) => SECTION_ID.test(id)), bottom = list(item.edges.bottom, 32, (id) => SECTION_ID.test(id));
    if (!top || !bottom) return null;
    out.edges = { top, bottom };
  }
  return out;
}
const NEWTAB_MODULES = ['workspace', 'artwork', 'name', 'mark', 'search', 'shortcuts', 'saved', 'recent'];
function cleanNewTab(item) {
  if (!only(item, ['id', 'modules', 'artwork', 'artStyle', 'daily', 'perTab', 'hourly', 'collection', 'rotation', 'picks', 'caption', 'frequent', 'shortcuts'])) return null;
  if (!isObject(item.modules) || Object.keys(item.modules).length !== NEWTAB_MODULES.length || !NEWTAB_MODULES.every((name) => typeof item.modules[name] === 'boolean')) return null;
  if (typeof item.artwork !== 'string' || !item.artwork || item.artwork.length > 120 || item.artwork.startsWith('personal:')) return null; // a personal picture is a file on one computer
  if (!['framed', 'full'].includes(item.artStyle) || !['built-in', 'landscapes', 'nature', 'space', 'architecture'].includes(item.collection) || !['all', 'picks'].includes(item.rotation)) return null;
  if (typeof item.daily !== 'boolean' || typeof item.perTab !== 'boolean' || typeof item.hourly !== 'boolean' || typeof item.caption !== 'boolean' || typeof item.frequent !== 'boolean') return null;
  const picks = list(item.picks, 200, (id) => id.length >= 1 && id.length <= 120 && !id.startsWith('personal:'));
  if (!picks || !Array.isArray(item.shortcuts) || item.shortcuts.length > 12) return null;
  const shortcuts = [], ids = new Set();
  for (const entry of item.shortcuts) {
    if (!isObject(entry) || !only(entry, ['id', 'title', 'url', 'start', 'sidebar']) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 80 || ids.has(entry.id)) return null;
    const url = addressOf(entry.url), title = text(entry.title, 80);
    if (!url || url.startsWith('acira:') || !title || !title.trim() || typeof entry.start !== 'boolean' || typeof entry.sidebar !== 'boolean') return null;
    ids.add(entry.id); shortcuts.push({ id: entry.id, title: title.trim(), url, start: entry.start, sidebar: entry.sidebar });
  }
  return { id: 'newtab', modules: Object.fromEntries(NEWTAB_MODULES.map((name) => [name, item.modules[name]])), artwork: item.artwork, artStyle: item.artStyle, daily: item.daily, perTab: item.perTab, hourly: item.hourly, collection: item.collection, rotation: item.rotation, picks, caption: item.caption, frequent: item.frequent, shortcuts };
}
const CUSTOMIZE = { toolbar: cleanToolbar, menu: cleanMenu, rail: cleanRail, 'rail-sections': cleanRailSections, newtab: cleanNewTab };

/** Cleans a Customize list: each known record once; anything else is dropped. Returns {items, dropped}. */
function cleanCustomize(input) {
  const out = [], dropped = [], seen = new Set();
  for (const raw of Array.isArray(input) ? input : []) {
    const id = isObject(raw) && typeof raw.id === 'string' ? raw.id : null;
    if (!id || !Object.hasOwn(CUSTOMIZE, id)) { dropped.push(String(id ?? raw).slice(0, 40)); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    const item = CUSTOMIZE[id](raw);
    if (item) out.push(item); else dropped.push(id);
  }
  return { items: out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), dropped };
}

/** Is a value plain JSON of a sane size (what the interface may answer with)? */
function plainBytes(value, max = MAX_ITEMS_BYTES) {
  try { const raw = JSON.stringify(value); return typeof raw === 'string' && raw.length <= max ? raw.length : -1; } catch { return -1; }
}

module.exports = { FAVORITES_MAX, FAVORITE_ICONS_MAX, MAX_ITEMS_BYTES, cleanFavorites, cleanFavoriteIcons, cleanCustomize, plainBytes, addressOf, NEWTAB_MODULES };
