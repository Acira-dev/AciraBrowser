'use strict';
// Launch plan, sync: the Spaces section (workspaces, pinned tabs, tab folders). Applied ONLY at launch or on "Sync now" (it moves things on screen). Items, read through the transfer feature's builder:
//   {id:'ws:<id>',     kind:'workspace', name, icon?, color?, order}        order = its place among the profile's own (unlocked) Spaces
//   {id:'folder:<id>', kind:'folder', name, color, pinned?, workspace:'ws:<id>'}
//   {id:'pin:<hash>',  kind:'pin', url, customTitle?, workspace:'ws:<id>'}  the id is made from the Space and the address: a pinned tab that was taken to another address counts as another pinned tab
//   {id:'icon:<hash>', kind:'icon', own}                                    15.1: that pinned tab's own icon, an item of its own (pin-icons.cjs says why)
// Never in this section: open tabs (they are never merged), locked (secured) Spaces and what is in them, private and Tor tabs, a Favorite's tab, page titles, whether a folder is folded.
// A Space removed on another computer NEVER closes a tab: its tabs and folders move to the first Space (an Undo on screen is the service's, not this adapter's). A folder removed elsewhere keeps its tabs (they leave the folder);
// a pinned tab removed elsewhere is unpinned here, not closed. A new Space is not added past the limit (16): that item is skipped and stays on the server.
const crypto = require('node:crypto');
const { build, clean, change, isMine, ordinary, sorted } = require('./common.cjs');
const { CAPS } = require('../../transfer/inventory.cjs');
const payloads = require('../../transfer/payload.cjs');
const imports = require('../../imports.cjs');
const runtime = require('../../runtime.cjs');
const { isIcon, iconItem, movedIcon, applyIcons } = require('./pin-icons.cjs');
const { createApart, isApart } = require('./apart.cjs');

const WS = 'ws:', FOLDER = 'folder:', PIN = 'pin:';
const pinId = (workspaceId, url) => PIN + crypto.createHash('sha256').update(`${workspaceId}\n${url}`).digest('hex').slice(0, 20);
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '') || url; } catch { return url; } };
const locked = (workspace) => workspace.secured === true || workspace.parked === true;

function createSpacesSection(deps) {
  const maxWorkspaces = deps.maxWorkspaces ?? runtime.MAX_WORKSPACES;
  const uuid = deps.randomUUID || crypto.randomUUID;

  /** 15.1: with profiles as spaces the workspaces are only put away on this computer (src/runtime/profileSpaces.ts): the account gets them, their folders and their pinned tabs as they come back, never as removed. */
  function whole() {
    const state = deps.getState();
    if (!(state.workspaces || []).some((item) => item.parked)) return state;
    const back = structuredClone(state); runtime.groupsToWorkspaces(back);
    return back;
  }

  async function read(profileId) {
    const state = whole(), payload = await build({ ...deps, getState: () => state }, profileId, ['spaces']);
    const items = new Map();
    (payload.spaces || []).forEach((space, order) => items.set(WS + space.id, { id: WS + space.id, kind: 'workspace', name: space.name || '', ...(space.icon ? { icon: space.icon } : {}), ...(space.color ? { color: space.color } : {}), order }));
    for (const group of payload.tabGroups || []) items.set(FOLDER + group.id, { id: FOLDER + group.id, kind: 'folder', name: group.name, color: group.color, ...(group.pinned === true ? { pinned: true } : {}), workspace: WS + group.workspaceId });
    for (const tab of payload.pinnedTabs || []) { const id = pinId(tab.workspaceId, tab.url), icon = iconItem(id, tab); if (items.has(id)) continue; items.set(id, { id, kind: 'pin', url: tab.url, ...(tab.customTitle ? { customTitle: tab.customTitle } : {}), workspace: WS + tab.workspaceId }); if (icon) items.set(icon.id, icon); }
    return sorted([...items.values()]);
  }

  /** The whole merged list, cleaned by the transfer validator: {spaces, tabGroups, pinnedTabs} by item id. */
  function cleaned(items) {
    const spaces = items.filter((item) => item.kind === 'workspace'), folders = items.filter((item) => item.kind === 'folder'), pins = items.filter((item) => item.kind === 'pin');
    const raw = {
      spaces: [...spaces].sort((a, b) => a.order - b.order).map((item) => ({ id: item.id.slice(WS.length), name: item.name, ...(item.icon ? { icon: item.icon } : {}), ...(item.color ? { color: item.color } : {}) })),
      tabGroups: folders.map((item) => ({ id: item.id.slice(FOLDER.length), name: item.name, color: item.color, collapsed: true, ...(item.pinned === true ? { pinned: true } : {}), workspaceId: String(item.workspace).slice(WS.length) })),
      pinnedTabs: pins.map((item) => ({ url: item.url, title: '', ...(item.customTitle ? { customTitle: item.customTitle } : {}), workspaceId: String(item.workspace).slice(WS.length), groupId: null })),
    };
    const out = clean(raw), made = new Map();
    for (const space of out.spaces || []) made.set(WS + space.id, { ...space, order: spaces.find((item) => item.id === WS + space.id)?.order ?? 0 });
    for (const group of out.tabGroups || []) if (group.workspaceId) made.set(FOLDER + group.id, group);
    for (const tab of out.pinnedTabs || []) if (tab.workspaceId) made.set(pinId(tab.workspaceId, tab.url), tab);
    return made;
  }

  return {
    counted: (item) => !isIcon(item) && !isApart(item), section: 'spaces', title: 'Spaces, pinned tabs and folders', available: true, quiet: false, applied: 'launch', mode: 'merge', place: 'order', limit: maxWorkspaces + CAPS.tabGroups + CAPS.tabs, // Spaces, folders and pinned tabs together
    read,
    cut: (profileId) => { const state = deps.getState(), mine = isMine(profileId); return (state.tabs || []).filter((tab) => mine(tab) && tab.pinned && !tab.privacy && !tab.favoriteId).length > CAPS.tabs || (state.tabGroups || []).filter((group) => mine(group) && !(state.workspaces || []).some((item) => item.secured && item.id === group.workspaceId)).length > CAPS.tabGroups; },
    /** Workspaces that stopped traveling because somebody locked them (apart.cjs). */
    apart: (profileId, context) => createApart({ context, status: (id) => { const found = deps.getState().workspaces.find((item) => isMine(profileId)(item) && WS + item.id === id); return found ? (found.secured === true ? 'secured' : 'open') : null; } }),
    join(all, server) {
      const here = all.filter((item) => !isApart(item));
      const idMap = new Map(), claimedWs = new Set(), claimedFolders = new Set();
      const serverWs = server.filter((item) => item.kind === 'workspace'), serverFolders = server.filter((item) => item.kind === 'folder');
      for (const item of here.filter((entry) => entry.kind === 'workspace').sort((a, b) => a.order - b.order)) {
        const found = serverWs.find((entry) => entry.name === item.name && !claimedWs.has(entry.id));
        if (found && found.id !== item.id) { claimedWs.add(found.id); idMap.set(item.id, found.id); }
      }
      const mapWs = (id) => idMap.get(id) ?? id;
      for (const item of here.filter((entry) => entry.kind === 'folder')) {
        const found = serverFolders.find((entry) => entry.name === item.name && entry.workspace === mapWs(item.workspace) && !claimedFolders.has(entry.id));
        if (found && found.id !== item.id) { claimedFolders.add(found.id); idMap.set(item.id, found.id); }
      }
      const pins = new Map();
      const items = here.filter((item) => !isIcon(item)).map((item) => {
        if (item.kind === 'workspace') return { ...item, id: mapWs(item.id) };
        if (item.kind === 'folder') return { ...item, id: idMap.get(item.id) ?? item.id, workspace: mapWs(item.workspace) };
        const workspace = mapWs(item.workspace);
        const id = pinId(workspace.slice(WS.length), item.url);
        pins.set(item.id, id);
        return { ...item, id, workspace };
      });
      return { idMap, items: [...items, ...here.filter(isIcon).map((item) => movedIcon(item, pins))] };
    },
    rekey(profileId, idMap) {
      if (!idMap.size) return;
      change(deps, (next) => {
        for (const [from, to] of idMap) {
          if (from.startsWith(WS)) {
            const old = from.slice(WS.length), id = to.slice(WS.length);
            if (next.workspaces.some((workspace) => workspace.id === id)) continue;
            for (const workspace of next.workspaces) if (workspace.id === old && workspace.browserProfileId === profileId) workspace.id = id;
            for (const item of [...next.tabs, ...(next.tabGroups || [])]) if (item.browserProfileId === profileId) { if (item.workspaceId === old) item.workspaceId = id; if (item.fromWorkspaceId === old) item.fromWorkspaceId = id; }
            if (next.activeWorkspaceId === old) next.activeWorkspaceId = id;
          } else if (from.startsWith(FOLDER)) {
            const old = from.slice(FOLDER.length), id = to.slice(FOLDER.length);
            if ((next.tabGroups || []).some((group) => group.id === id)) continue;
            for (const group of next.tabGroups || []) { if (group.id === old && group.browserProfileId === profileId) group.id = id; if (group.parentGroupId === old) group.parentGroupId = id; }
          }
        }
      });
    },
    async apply(profileId, plan) {
      const wanted = [...(plan.add || []), ...(plan.change || [])];
      if (!ordinary(deps.getState(), profileId)) return { skipped: wanted.map((item) => item.id) };
      const target = cleaned(plan.items || []);
      const skipped = wanted.filter((item) => !isIcon(item) && !target.has(item.id)).map((item) => item.id);
      change(deps, (next) => {
        next.tabGroups ||= [];
        const own = () => next.workspaces.filter(isMine(profileId));
        const effective = (item) => [item.fromWorkspaceId, item.workspaceId].find((id) => id && own().some((workspace) => workspace.id === id)) ?? own()[0]?.id ?? '';
        const away = (item) => own().some((workspace) => workspace.id === effective(item) && workspace.parked === true); // its workspace is put away: what happened to it elsewhere waits until it is back
        const tabs = () => next.tabs.filter((tab) => tab.browserProfileId === profileId && !tab.privacy);
        const pinnedById = () => new Map(tabs().filter((tab) => tab.pinned === true && !tab.favoriteId && payloads.webUrl(tab.url)).map((tab) => [pinId(effective(tab), payloads.webUrl(tab.url)), tab]));

        // ---- removals: nothing is ever closed
        for (const id of plan.remove || []) {
          if (id.startsWith(WS)) {
            const raw = id.slice(WS.length), workspace = own().find((item) => item.id === raw);
            if (!workspace) continue;
            const rest = own().filter((item) => item !== workspace && !locked(item));
            if (locked(workspace) || !rest.length) { skipped.push(id); continue; }
            const first = own()[0];
            for (const item of [...next.tabs, ...next.tabGroups]) if (item.browserProfileId === profileId && !item.workspaceId && first) item.workspaceId = first.id; // "no stamp" means the first Space: say so before it may go
            for (const item of [...next.tabs, ...next.tabGroups]) if (item.browserProfileId === profileId && item.workspaceId === raw) item.workspaceId = rest[0].id;
            next.workspaces.splice(next.workspaces.indexOf(workspace), 1);
            if (next.activeWorkspaceId === raw) next.activeWorkspaceId = rest[0].id;
          } else if (id.startsWith(FOLDER)) {
            const raw = id.slice(FOLDER.length), group = next.tabGroups.find((item) => item.id === raw && item.browserProfileId === profileId);
            if (!group) continue;
            if (away(group)) { skipped.push(id); continue; }
            for (const tab of tabs()) if (tab.group === group.name && effective(tab) === effective(group)) tab.group = '';
            next.tabGroups.splice(next.tabGroups.indexOf(group), 1);
            for (const other of next.tabGroups) if (other.parentGroupId === raw) delete other.parentGroupId;
          } else if (id.startsWith(PIN)) {
            const tab = pinnedById().get(id);
            if (tab && away(tab)) skipped.push(id);
            else if (tab) { tab.pinned = false; delete tab.ownIcon; } // unpinned, still open; its own icon belonged to the pin
          }
        }

        // ---- Spaces first (folders and pins stand in them)
        const incoming = [...target.entries()];
        for (const [id, space] of incoming.filter(([key]) => key.startsWith(WS))) {
          if (!wanted.some((item) => item.id === id)) continue;
          const raw = id.slice(WS.length), have = own().find((item) => item.id === raw);
          const icon = space.icon && runtime.validWorkspaceIcon(space.icon) ? space.icon : null, color = typeof space.color === 'string' && /^#[0-9a-f]{6}$/i.test(space.color) ? space.color.toLowerCase() : null;
          if (have) {
            if (locked(have)) { skipped.push(id); continue; }
            have.name = space.name || '';
            if (icon) have.icon = icon; else delete have.icon;
            if (color) have.color = color; else delete have.color;
          } else if (own().length >= maxWorkspaces) skipped.push(id);
          else { next.workspaces.push({ id: raw, name: space.name || '', browserProfileId: profileId, ...(icon ? { icon } : {}), ...(color ? { color } : {}) }); }
        }
        // ---- folders
        for (const [id, group] of incoming.filter(([key]) => key.startsWith(FOLDER))) {
          if (!wanted.some((item) => item.id === id)) continue;
          const raw = id.slice(FOLDER.length), space = own().find((item) => item.id === group.workspaceId);
          if (!space || locked(space)) { skipped.push(id); continue; }
          const have = next.tabGroups.find((item) => item.id === raw && item.browserProfileId === profileId);
          if (have) {
            if (have.name !== group.name) for (const tab of tabs()) if (tab.group === have.name && effective(tab) === effective(have)) tab.group = group.name;
            Object.assign(have, { name: group.name, color: group.color, workspaceId: group.workspaceId });
            if (group.pinned === true) have.pinned = true; else delete have.pinned;
          } else next.tabGroups.push({ id: raw, name: group.name, color: group.color, collapsed: true, browserProfileId: profileId, workspaceId: group.workspaceId, ...(group.pinned === true ? { pinned: true } : {}) });
        }
        // ---- pinned tabs
        const have = pinnedById();
        for (const [id, pin] of incoming.filter(([key]) => key.startsWith(PIN))) {
          if (!wanted.some((item) => item.id === id)) continue;
          const space = own().find((item) => item.id === pin.workspaceId);
          if (!space || locked(space)) { skipped.push(id); continue; }
          let tab = have.get(id);
          if (!tab) {
            const same = tabs().find((item) => !item.pinned && !item.favoriteId && !item.group && effective(item) === pin.workspaceId && payloads.webUrl(item.url) === pin.url);
            if (same) { same.pinned = true; tab = same; }
            else { tab = { ...imports.importedTab('tab-' + uuid(), { url: pin.url, title: hostOf(pin.url) }, profileId, ''), pinned: true, workspaceId: pin.workspaceId }; next.tabs.push(tab); }
          }
          if (pin.customTitle) tab.customTitle = pin.customTitle; else delete tab.customTitle;
        }
        skipped.push(...applyIcons(wanted, pinnedById()));
        // ---- the order of the Spaces
        const order = new Map(incoming.filter(([key]) => key.startsWith(WS)).map(([key, space]) => [key.slice(WS.length), space.order]));
        const slots = next.workspaces.map((workspace, at) => (workspace.browserProfileId === profileId && !locked(workspace) ? at : -1)).filter((at) => at >= 0);
        const ranked = slots.map((at) => next.workspaces[at]).sort((a, b) => (order.has(a.id) ? order.get(a.id) : 1e9) - (order.has(b.id) ? order.get(b.id) : 1e9));
        slots.forEach((at, index) => { next.workspaces[at] = ranked[index]; });
      });
      return { skipped: [...new Set(skipped)] };
    },
  };
}

module.exports = { createSpacesSection, pinId };
