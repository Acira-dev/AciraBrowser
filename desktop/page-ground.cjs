'use strict';
// 15.1, a link opened in front: what a new page's view shows until the page paints for the first time. When a page of that site is open already, its own colour is known (page-backing.cjs), and the next page of the site
// most likely has the same: no dark square before a light page, no white one before a dark page. Null: not known, and the view shows the window's own surface as before (private-veil.cjs).
const hostOf = url => { try { const { protocol, host } = new URL(url); return /^https?:$/.test(protocol) ? host : ''; } catch { return ''; } };
/** `pages`: tab id -> { view, backing, backingKnown }. A page that declares no background has the white canvas. */
function knownGround(pages, url) {
  const host = hostOf(url); if (!host) return null; let found = null;
  for (const entry of pages.values()) try { const wc = entry.view.webContents; if (entry.backingKnown && !entry.veil && !entry.backdrop && !wc.isDestroyed() && hostOf(wc.getURL()) === host) found = entry.backing || '#ffffff'; } catch { /* a page that is going away */ }
  return found;
}
module.exports = { knownGround };
