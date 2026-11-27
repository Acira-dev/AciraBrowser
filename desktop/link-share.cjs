'use strict';
// Beta 14.6: the optional toolbar button "Share" and its card (a member's idea, after the Windows share window). Everything handed on is the page's CLEAN address: the same cleaner as the right-click "Copy clean link"
// (browser-services/clean-link.cjs: the tracking parameters out, signed and sign-in links byte for byte). Nothing is stored, in a private window either, and nothing leaves the computer until the person picks a target:
// a web target is that service's own share address, opened in a new tab of the same kind as the page (a private page's share stays private).
// "More…" is the Mac's own share menu (AirDrop, Messages, Notes...). Windows and Linux have no "More": Electron has no call for the Windows share window (see features/ShareCard.tsx for what it would take).
const { cleanLink } = require('./browser-services/clean-link.cjs');
const { qrCode } = require('./browser-services/qr-code.cjs');

/** A page with an address to hand on: a web page at an http(s) address. The New Tab page and Acira's own pages have none. */
const shareable = tab => !!tab && tab.contentKind === 'web' && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url);

const enc = encodeURIComponent;
/** Each web target's own share address. Nothing is sent by opening it: the person still presses send or post there. */
const webTargets = {
  whatsapp: ({ url, title }) => `https://wa.me/?text=${enc(title ? title + ' ' + url : url)}`,
  telegram: ({ url, title }) => `https://t.me/share/url?url=${enc(url)}&text=${enc(title)}`,
  x: ({ url, title }) => `https://x.com/intent/post?url=${enc(url)}&text=${enc(title)}`,
  facebook: ({ url }) => `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`,
  linkedin: ({ url }) => `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`,
  reddit: ({ url, title }) => `https://www.reddit.com/submit?url=${enc(url)}&title=${enc(title)}`
};
/** Discord has no share address: the link is copied and Discord opens, for the person to paste it. */
const DISCORD_HOME = 'https://discord.com/channels/@me';

function createLinkShare({ getTab, platform, clipboard, ShareMenu, getWindow, scale = () => 1, toast, openTab, openExternal, t }) {
  const linkOf = tabId => { const tab = getTab(tabId); if (!shareable(tab)) return null; const cleaned = cleanLink(tab.url); return { tab, url: cleaned.url, removed: cleaned.removed.length, title: String(tab.title || '').slice(0, 300) }; };
  const systemMenu = () => platform === 'darwin' && typeof ShareMenu === 'function';
  const inNewTab = (url, tab) => openTab({ url, afterId: tab.id, browserProfileId: tab.browserProfileId, ...(tab.privacy === 'private' || tab.privacy === 'tor' ? { privacy: tab.privacy } : {}) });

  /** What the card draws: the clean link, the page's title, how many trackers came out, the link's QR code (null when it is too long for one) and whether "More…" exists here. */
  function info(tabId) {
    const link = linkOf(tabId); if (!link) return { ok: false };
    const code = qrCode(link.url);
    return { ok: true, url: link.url, title: link.title, removed: link.removed, qr: code ? { size: code.size, rows: code.rows } : null, more: systemMenu() };
  }
  /** The card's Copy button (the card shows the check itself: a toast would take the card's place). */
  async function copy(tabId) {
    const link = linkOf(tabId); if (!link) return { ok: false };
    await clipboard.writeText(link.url);
    return { ok: true, removed: link.removed };
  }
  /** A round target of "Share using". */
  async function target(tabId, to) {
    const link = linkOf(tabId); if (!link) return { ok: false };
    if (to === 'email') { await openExternal(`mailto:?subject=${enc(link.title)}&body=${enc(link.url)}`); return { ok: true }; }
    if (to === 'discord') { await clipboard.writeText(link.url); inNewTab(DISCORD_HOME, link.tab); toast(t('linkshare.pasteInDiscord')); return { ok: true }; }
    if (!Object.hasOwn(webTargets, to)) throw new Error('Unknown share target');
    inNewTab(webTargets[to](link), link.tab);
    return { ok: true };
  }
  /** "More…": the Mac's share menu with the clean link and the page's title, under the button that was pressed (`anchor`, the interface's CSS px). */
  function more(tabId, anchor) {
    const link = linkOf(tabId), window = getWindow(); if (!link || !systemMenu() || !window) return { ok: false };
    const menu = new ShareMenu({ urls: [link.url], ...(link.title ? { texts: [link.title] } : {}) }), s = scale();
    menu.popup({ window, ...(anchor ? { x: Math.round(anchor.x * s), y: Math.round((anchor.y + anchor.height) * s) } : {}) });
    return { ok: true };
  }

  /** One request from the card ({tabId, action, to?, anchor?}); anything else is refused. */
  async function run({ tabId, action, to, anchor }) {
    if (typeof tabId !== 'string' || tabId.length > 200) throw new Error('Invalid link request');
    if (anchor !== undefined && !(anchor && typeof anchor === 'object' && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(anchor[key]) && Math.abs(anchor[key]) <= 20000))) throw new Error('Invalid link anchor');
    if (action === 'info') return info(tabId);
    if (action === 'copy') return copy(tabId);
    if (action === 'target') { if (typeof to !== 'string') throw new Error('Unknown share target'); return target(tabId, to); }
    if (action === 'more') return more(tabId, anchor);
    throw new Error('Unknown link action');
  }
  return { run, info, copy, target, more };
}

module.exports = { createLinkShare, shareable, webTargets };
