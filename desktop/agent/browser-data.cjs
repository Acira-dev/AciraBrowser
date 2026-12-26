'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Read-only history and bookmarks search for the agent (BrowserHost.browserData in packages/agent-core/src/contracts.ts; AC-18).
// "Find the article I read last week" and "open my bookmark for the invoices portal" need the browser's own records. This only READS the
// windows' shared state (browsingHistory / bookmarkNodes) for ONE profile: restricted profiles (private, Tor, secured) are refused, private
// windows never wrote history in the first place, only http(s) rows are returned, results are capped, and nothing is changed.
// The tools that call it live in agent-core (history_search / bookmarks_search) and pass only the run's own home profile.

const MAX_RESULTS = 50;
const MAX_QUERY_WORDS = 8;

function createBrowserData({ windows, usable, restrictedProfile, hidden = () => false }) {
  function statesOf(profileId) {
    const out = [];
    if (typeof profileId !== 'string' || !profileId) return out;
    for (const adapter of windows) {
      if (!usable(adapter)) continue;
      let st;
      try { st = adapter.state(); } catch { continue; }
      const profile = (st.browserProfiles || []).find(p => p.id === profileId);
      if (profile && !restrictedProfile(profile)) out.push(st);
    }
    return out;
  }
  const wordsOf = q => String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_WORDS);
  const isWeb = url => typeof url === 'string' && /^https?:\/\//i.test(url);
  const cap = (n, d) => Math.max(1, Math.min(MAX_RESULTS, Number.isInteger(n) ? n : d));

  /** A visit that came from sync, a transfer or an import. Without a mark it says nothing: an Acira from before the mark, and every other browser, writes none. */
  const cameIn = (row) => Boolean(row.syncFrom || row.importBatchId);
  /** The addresses of one profile that are the person's alone (a visit or a bookmark is marked, whichever copy of it), and those they opened here in an ordinary tab, which is what makes such an address an ordinary page again. */
  const marksOf = (st, profileId) => {
    const persons = new Set(), ordinary = new Set();
    for (const row of st.browsingHistory || []) if (row && row.browserProfileId === profileId) { if (row.personOnly) persons.add(row.url); else if (!cameIn(row)) ordinary.add(row.url); }
    for (const n of st.bookmarkNodes || []) if (n && n.browserProfileId === profileId && n.url && n.personOnly) persons.add(n.url);
    return { persons, ordinary };
  };

  return {
    async searchHistory({ profileId, query, limit, sinceMs }) {
      const words = wordsOf(query);
      const since = Number.isFinite(sinceMs) ? sinceMs : 0;
      const seen = new Map(); // url -> newest visit
      for (const st of statesOf(profileId)) {
        const { persons, ordinary } = marksOf(st, profileId);
        for (const row of st.browsingHistory || []) {
          if (!row || row.browserProfileId !== profileId || !isWeb(row.url) || row.personOnly || hidden(row.url)) continue; // PAY9: `personOnly` is written when the visit is made (runtime core.ts), by the tab it was made in
          if (cameIn(row) && persons.has(row.url) && !ordinary.has(row.url)) continue;
          const at = Date.parse(row.time);
          if (!Number.isFinite(at) || at < since) continue;
          const hay = `${row.title || ''} ${row.url}`.toLowerCase();
          if (!words.every(w => hay.includes(w))) continue;
          const prev = seen.get(row.url);
          if (!prev || at > prev.visitedAt) seen.set(row.url, { url: row.url, title: String(row.title || '').slice(0, 300), visitedAt: at });
        }
      }
      return [...seen.values()].sort((a, b) => b.visitedAt - a.visitedAt).slice(0, cap(limit, 20));
    },
    async searchBookmarks({ profileId, query, limit }) {
      const words = wordsOf(query);
      const out = [];
      const seen = new Set();
      for (const st of statesOf(profileId)) {
        const nodes = st.bookmarkNodes || [];
        const byId = new Map(nodes.map(n => [n.id, n]));
        // A page only ever visited in a payment or sign-in tab is the person's, however it was saved; one they also visit in an ordinary tab is an ordinary page, as in the history
        const { persons, ordinary } = marksOf(st, profileId);
        for (const n of nodes) {
          if (!n || n.browserProfileId !== profileId || !isWeb(n.url) || seen.has(n.id) || hidden(n.url)) continue; // Payments P3: a bookmarked payment address is the person's, as in the history
          if ((n.personOnly || persons.has(n.url)) && !ordinary.has(n.url)) continue;
          let folder = '';
          for (let p = byId.get(n.parentId), depth = 0; p && depth < 5; p = byId.get(p.parentId), depth++) folder = p.title ? (folder ? `${p.title} / ${folder}` : String(p.title)) : folder;
          const hay = `${n.title || ''} ${n.url} ${folder}`.toLowerCase();
          if (!words.every(w => hay.includes(w))) continue;
          seen.add(n.id);
          const at = Date.parse(n.createdAt);
          out.push({ url: n.url, title: String(n.title || '').slice(0, 300), ...(folder ? { folder: folder.slice(0, 200) } : {}), ...(Number.isFinite(at) ? { addedAt: at } : {}) });
        }
      }
      return out.slice(0, cap(limit, 20));
    },
  };
}

module.exports = { createBrowserData, MAX_RESULTS };
