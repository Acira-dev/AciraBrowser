import { keptOwnIcon } from '../runtime/ownIcon';
import { readSidebarApps, changeSidebarAppsRecord, normalizeAppUrl, SIDEBAR_APPS_MAX, type SidebarApp } from './sidebarApps';
import { DEFAULT_STACK_LIMIT, validStackLimit, type StackLimitChoice } from './favoritesStackLimit';
import { readToolbarItems, setToolbarItems, resetToolbarItems, normalizeToolbarItems } from './toolbarPrefs';
import { readMenuLayout, setMenuLayout, resetMenuLayout, normalizeMenuLayout } from './menuPrefs';
import { readRailPrefs, setRailPrefs, SIDEBAR_FOLDERS } from './railPrefs';
import { readNewTabPreferences, updateNewTabPreferences, forgetNewTabPreferences, defaultArtwork, type NewTabPreferences } from './newTabPreferences';

/**
 * Sync, round 4 (S2): Favorites and Customize in the interface's own storage, as items the sync engine can merge. The main process cannot read localStorage, so desktop/sync/renderer-bridge.cjs asks an open window and
 * `runtime/syncBridge.ts` answers with the functions below. What an item holds, and what is checked on the way back in, is described in desktop/sync/sections/renderer-items.cjs (main checks everything again).
 *
 * Reading: only what the person has set. A layout with no stored value is the default on this computer and is NOT sent (an untouched computer must never overwrite a customised one with defaults).
 * Writing: through each store's own module, so every value is normalized the way the interface reads it and every window follows the change (the modules' own events). A removed record goes back to "never set".
 *
 *   favorites   app:<id> {url, title, icon?}, order {ids}, display {hidden?, place?, limit?}      icons: only ones the person chose (`iconChosen`); a picture the browser took from the site is fetched again on each computer
 *   customize   toolbar, menu, rail, rail-sections, newtab                                          never a video wallpaper, "own pictures", a personal picture's id, a collection's random seed, folded sidebar sections
 *
 * Ordinary profiles only (a private window has no stored layout to move). Pure over the stores: tests give them a localStorage stand-in.
 */
export type SyncItem = { id: string } & Record<string, unknown>;
export interface SyncPlan { items: SyncItem[]; changed: string[]; remove: string[] }

const stored = (key: string): boolean => { try { return localStorage.getItem(key) !== null; } catch { return false; } };
const KEYS = { favorites: 'acira-sidebar-apps:', toolbar: 'acira-toolbar-items:', menu: 'acira-menu-layout:', rail: 'acira-rail-prefs:', newtab: 'acira-new-tab:' } as const;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

// ------------------------------------------------------------------------------------------------------ favorites
const appKey = (id: string) => 'app:' + id;
export function readFavoritesItems(profile: string): SyncItem[] {
  if (!stored(KEYS.favorites + profile)) return [];
  const value = readSidebarApps(profile), items: SyncItem[] = [];
  for (const app of value.apps.slice(0, SIDEBAR_APPS_MAX)) {
    const chosen = (app as SidebarApp & { iconChosen?: boolean }).iconChosen === true && app.icon ? { icon: app.icon } : {};
    items.push({ id: appKey(app.id), url: app.url, title: app.title, ...chosen });
  }
  if (value.apps.length) items.push({ id: 'order', ids: value.apps.slice(0, SIDEBAR_APPS_MAX).map(app => appKey(app.id)) });
  const display = { ...(value.hidden ? { hidden: true } : {}), ...(value.place === 'bottom' ? { place: 'bottom' } : {}), ...(value.limit !== undefined && value.limit !== DEFAULT_STACK_LIMIT ? { limit: value.limit } : {}) };
  if (Object.keys(display).length) items.push({ id: 'display', ...display });
  return items;
}

/** Writes the plan into this profile's Favorites. Returns the ids that were not written (a tile whose address is already a tile here under another id, a tile past the cap; the order when it names a tile that is not here). */
export function applyFavoritesPlan(profile: string, plan: SyncPlan): string[] {
  const skipped: string[] = [], changed = new Set(plan.changed), removed = new Set(plan.remove);
  const incoming = plan.items.filter(item => item.id.startsWith('app:') && changed.has(item.id));
  const order = plan.items.find(item => item.id === 'order' && changed.has('order'));
  const display = plan.items.find(item => item.id === 'display');
  const touches = incoming.length || order || changed.has('display') || [...removed].some(id => id.startsWith('app:') || id === 'display');
  if (!touches) return skipped;
  changeSidebarAppsRecord(profile, value => {
    let apps = value.apps.filter(app => !removed.has(appKey(app.id)));
    for (const item of incoming) {
      const id = item.id.slice(4), url = normalizeAppUrl(String(item.url ?? '')), title = typeof item.title === 'string' ? item.title : '';
      if (!url) { skipped.push(item.id); continue; }
      const at = apps.findIndex(app => app.id === id), icon = typeof item.icon === 'string' ? item.icon : undefined;
      if (at >= 0) { apps = apps.map((app, index) => (index === at ? { ...app, url, title: (title.trim() || app.title).slice(0, 80), ...(icon ? { icon } : {}) } : app)); continue; }
      // the same address already is a tile here, under its own id: kept as it is (a tile's id ties its tab to it), never doubled
      if (apps.some(app => app.url === url) || apps.length >= SIDEBAR_APPS_MAX) { skipped.push(item.id); continue; }
      apps = [...apps, { id, url, title: (title.trim() || url).slice(0, 80), ...(icon ? { icon } : {}) }];
    }
    if (order && Array.isArray(order.ids)) {
      const rank = new Map(strings(order.ids).map((id, index) => [id, index]));
      apps = apps.map((app, index) => ({ app, at: rank.has(appKey(app.id)) ? rank.get(appKey(app.id))! : rank.size + index })).sort((a, b) => a.at - b.at).map(entry => entry.app);
    }
    // 15.1: an order that names a tile that is not here (it did not fit, its address is a tile already) is only partly written, and says so: this computer's shorter one never takes the account's place (desktop/sync/sync-held.cjs)
    if (order && Array.isArray(order.ids) && strings(order.ids).some(id => !apps.some(app => appKey(app.id) === id))) skipped.push('order');
    const next = { ...value, apps, seeded: true };
    if (changed.has('display') && display) {
      next.hidden = display.hidden === true;
      if (display.place === 'bottom') next.place = 'bottom'; else delete next.place;
      if (validStackLimit(display.limit) && display.limit !== DEFAULT_STACK_LIMIT) next.limit = display.limit as StackLimitChoice; else delete next.limit;
    } else if (removed.has('display')) { next.hidden = false; delete next.place; delete next.limit; }
    return next;
  });
  return skipped;
}

// 15.1: the icons the person gave the tiles, a list of its own beside the Favorites (why: desktop/sync/sections/renderer-items.cjs). A tile that never had one says nothing, '' says "back to the site's icon".
const OWN = 'own:';
export function readFavoriteIconItems(profile: string): SyncItem[] {
  return stored(KEYS.favorites + profile) ? readSidebarApps(profile).apps.slice(0, SIDEBAR_APPS_MAX).flatMap(app => (app.own === undefined ? [] : [{ id: OWN + app.url, own: app.own }])) : [];
}
/** Puts the icons on the tiles with those addresses. Returns the ids whose tile is not here: they stay in the account. One that is not in the account any more says nothing: the tile keeps what it wears. */
export function applyFavoriteIconsPlan(profile: string, plan: SyncPlan): string[] {
  const changed = new Set(plan.changed), icons = new Map(plan.items.filter(item => changed.has(item.id) && keptOwnIcon(item.own)).map(item => [item.id, item.own as string]));
  const here = new Set(readSidebarApps(profile).apps.map(app => OWN + app.url)), skipped = plan.changed.filter(id => !icons.has(id) || !here.has(id));
  if (skipped.length < changed.size) changeSidebarAppsRecord(profile, value => ({ ...value, apps: value.apps.map(app => { const own = icons.get(OWN + app.url); return own === undefined ? app : { ...app, own }; }) }));
  return skipped;
}

// ------------------------------------------------------------------------------------------------------ customize
/** The New Tab fields that travel: never ownVideo, videoOnBattery, ownImages, collectionSeed, collectionExcludeId, version, a personal picture's id. */
const newTabItem = (value: NewTabPreferences): SyncItem => ({
  id: 'newtab', modules: { ...value.modules }, artwork: value.artwork.startsWith('personal:') ? defaultArtwork : value.artwork, artStyle: value.artStyle, daily: value.daily, perTab: value.perTab, hourly: value.hourly,
  collection: value.collection, rotation: value.rotation, picks: value.picks.filter(id => !id.startsWith('personal:')).slice(0, 200), caption: value.caption, frequent: value.frequent, shortcuts: value.shortcuts.map(entry => ({ ...entry })),
});

export function readCustomizeItems(profile: string): SyncItem[] {
  const items: SyncItem[] = [];
  if (stored(KEYS.toolbar + profile)) items.push({ id: 'toolbar', items: readToolbarItems(profile).map(item => ({ id: item.id, visible: item.visible })) });
  if (stored(KEYS.menu + profile)) { const menu = readMenuLayout(profile); items.push({ id: 'menu', main: [...menu.main], more: [...menu.more], hidden: [...menu.hidden] }); }
  if (stored(KEYS.rail + profile)) {
    const rail = readRailPrefs(profile);
    items.push({ id: 'rail', tabs: rail.tabs === true, newTabsTop: rail.newTabsTop !== false, newTabsTopChosen: rail.newTabsTopChosen === true, folders: SIDEBAR_FOLDERS.includes(rail.folders as never) ? rail.folders : 'mixed' });
    if (rail.sections) items.push({ id: 'rail-sections', order: [...rail.sections.order], hidden: [...rail.sections.hidden], ...(rail.sections.shelfHidden ? { shelfHidden: [...rail.sections.shelfHidden] } : {}), ...(rail.sections.edges ? { edges: { top: [...rail.sections.edges.top], bottom: [...rail.sections.edges.bottom] } } : {}) });
  }
  if (stored(KEYS.newtab + profile)) items.push(newTabItem(readNewTabPreferences(profile)));
  return items;
}

/** Writes the plan into this profile's layouts. Returns the ids that were not written. */
export function applyCustomizePlan(profile: string, plan: SyncPlan): string[] {
  const skipped: string[] = [], changed = new Set(plan.changed);
  for (const item of plan.items) {
    if (!changed.has(item.id)) continue;
    try {
      if (item.id === 'toolbar') setToolbarItems(normalizeToolbarItems(item.items), profile);
      else if (item.id === 'menu') setMenuLayout(normalizeMenuLayout({ main: item.main, more: item.more, hidden: item.hidden }), profile);
      else if (item.id === 'rail') setRailPrefs({ tabs: item.tabs === true, newTabsTop: item.newTabsTop !== false, newTabsTopChosen: item.newTabsTopChosen === true, folders: SIDEBAR_FOLDERS.includes(item.folders as never) ? item.folders as never : 'mixed' }, profile);
      else if (item.id === 'rail-sections') setRailPrefs({ sections: { order: strings(item.order), hidden: strings(item.hidden), ...(Array.isArray(item.shelfHidden) ? { shelfHidden: strings(item.shelfHidden) } : {}), ...(isRecord(item.edges) ? { edges: { top: strings(item.edges.top), bottom: strings(item.edges.bottom) } } : {}) } }, profile);
      else if (item.id === 'newtab') {
        const { id: _id, ...patch } = item;
        // this computer's own picture is never replaced by the placeholder that stands for it in the item
        if (patch.artwork === defaultArtwork && readNewTabPreferences(profile).artwork.startsWith('personal:')) delete patch.artwork;
        updateNewTabPreferences(profile, patch as Partial<NewTabPreferences>);
      } else skipped.push(item.id);
    } catch { skipped.push(item.id); }
  }
  for (const id of plan.remove) {
    try {
      if (id === 'toolbar') resetToolbarItems(profile);
      else if (id === 'menu') resetMenuLayout(profile);
      else if (id === 'rail-sections') setRailPrefs({ sections: undefined }, profile);
      else if (id === 'newtab') forgetNewTabPreferences(profile);
      // 'rail' stays: its stored record also holds this computer's folded sections, and a removal of it is never sent by a computer that has the record
    } catch { skipped.push(id); }
  }
  return skipped;
}
