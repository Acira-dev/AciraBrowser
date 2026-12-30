'use strict';
// Round 4 (S2), sync: tabs on your other computers (plan 5.4). Each computer uploads ONLY its own list of open tabs, one package per computer (`part` is the computer's id), like the list of extensions: nothing is merged,
// and nothing from another computer is ever opened, closed or changed here by itself. The other computers' lists are read and shown, read-only, by computer with the time each was last updated, in History and in the tab
// viewer; clicking one opens it as a NEW tab on the computer in front of the person (the interface does that; nothing in this file opens anything). Off until its constant is on (sync-config.cjs TABS_SYNC_ENABLED).
//
// What is uploaded, at most 500 tabs: {id:'meta', name, platform} (the computer's own name, sealed with everything else) and one row per tab {id:'<n>', title, url, workspace?, pinned?}.
//   never: a private, Tor or secured tab, a tab of another profile, a tab in a locked (secured or parked) Space, a page that is not a web address (Acira's own pages, files), an address with a sign-in in it, the empty page.
// Cadence: when the list changed, at most every 15 minutes, and once at launch (the engine's own-part rule `minGapMs`); sync's own timing decides when a round runs.
// What is read back is UNTRUSTED (a package of another computer): `computers()` keeps only web addresses, caps and trims every text, and gives the interface plain rows.
const os = require('node:os');
const { webUrl } = require('../../transfer/payload.cjs');

const MAX_TABS = 500, GAP_MS = 15 * 60 * 1000;
const clip = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const PLATFORMS = ['darwin', 'win32', 'linux'];
const computerName = (deps) => clip((typeof deps.computerName === 'function' ? deps.computerName() : null) || (() => { try { return os.hostname(); } catch { return ''; } })(), 60);

function createTabsSection(deps) {
  const { tabsSyncEnabled } = require('../sync-config.cjs');
  const on = () => { try { return tabsSyncEnabled(deps.env || process.env) === true; } catch { return false; } };
  const states = () => (typeof deps.windowStates === 'function' ? deps.windowStates() : [deps.getState()]);
  const notAvailable = async () => { throw Object.assign(new Error('tabs: not available'), { code: 'not-available' }); };

  /** This computer's own list for a profile, over every window that is open. */
  async function read(profileId, context) {
    const apart = new Set(context?.load?.('spaces-apart')?.theirs || []); // a workspace locked on another computer: this one's own copy of it is not sent either (apart.cjs)
    const rows = [], seen = new Set();
    for (const state of states()) {
      const profile = (state.browserProfiles || []).find((item) => item.id === profileId && !item.private && !item.tor);
      if (!profile) continue;
      const spaces = (state.workspaces || []).filter((item) => item.browserProfileId === profileId);
      const locked = new Set(spaces.filter((item) => item.secured === true || item.parked === true || apart.has('ws:' + item.id)).map((item) => item.id));
      const open = spaces.filter((item) => !locked.has(item.id));
      const names = new Map(open.map((item) => [item.id, clip(item.name, 60)]));
      const first = open[0] && open[0].id;
      for (const tab of state.tabs || []) {
        if (rows.length >= MAX_TABS) break;
        if (!tab || tab.browserProfileId !== profileId || tab.privacy || tab.personOnly || tab.blank === true || seen.has(tab.id)) continue; // Payments (security review re-check 2): a payment or sign-in tab never goes to another computer
        const url = webUrl(tab.url);
        if (!url) continue;
        const space = tab.workspaceId || first;
        if (space && locked.has(space)) continue;
        seen.add(tab.id);
        const workspace = names.get(space) || '';
        const title = clip(tab.customTitle || tab.title, 200);
        rows.push({ id: String(rows.length), title, url, ...(workspace ? { workspace } : {}), ...(tab.pinned === true ? { pinned: true } : {}) });
      }
    }
    const platform = (deps.app && deps.app.platform) || process.platform;
    return [{ id: 'meta', name: computerName(deps), platform: PLATFORMS.includes(platform) ? platform : 'linux' }, ...rows];
  }

  /** The other computers' lists as plain rows for the interface: [{part, name, platform, updatedAt (ms, 0 unknown), tabs:[{title, url, workspace, pinned}]}], newest first; a computer with no tab to show is left out. */
  function computers(lists) {
    const out = [];
    for (const list of Array.isArray(lists) ? lists : []) {
      const rows = Array.isArray(list && list.items) ? list.items : [];
      const meta = rows.find((item) => item && item.id === 'meta') || {};
      const tabs = [];
      for (const item of rows) {
        if (!item || item.id === 'meta' || typeof item !== 'object' || tabs.length >= MAX_TABS) continue;
        const url = webUrl(item.url);
        if (!url) continue;
        tabs.push({ title: clip(item.title, 200) || url, url, workspace: clip(item.workspace, 60), pinned: item.pinned === true });
      }
      if (!tabs.length) continue;
      const when = Date.parse(list.updatedAt);
      out.push({ part: clip(list.part, 80), name: clip(meta.name, 60), platform: PLATFORMS.includes(meta.platform) ? meta.platform : 'linux', updatedAt: Number.isFinite(when) ? when : 0, tabs });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt || (a.part < b.part ? -1 : 1));
  }

  return {
    section: 'tabs', title: 'Tabs on other computers', quiet: true, applied: 'background', mode: 'own-part', limit: MAX_TABS + 1, minGapMs: GAP_MS,
    get available() { return on(); },
    get reason() { return on() ? undefined : 'not turned on in this build'; },
    read: async (profileId, context) => (on() ? read(profileId, context) : notAvailable()),
    computers,
    apply: async () => (on() ? { skipped: [] } : notAvailable()), // read-only: nothing is ever opened, closed or changed here by it
  };
}

module.exports = { createTabsSection, MAX_TABS, GAP_MS };
