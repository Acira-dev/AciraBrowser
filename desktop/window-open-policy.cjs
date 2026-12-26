'use strict';
// Where a page's new window goes. Chromium decides first and Electron hands us its answer as details.disposition; the window.open() feature
// string (details.features) decides between a pop-up window and a tab the same way the HTML standard's "popup window is requested" check
// does, so this follows Chrome and not a guess about the link:
//   foreground-tab / background-tab / default  -> a tab (background for Ctrl or middle click)
//   new-window with popup features             -> a pop-up window (OAuth and payment pop-ups; opener kept)
//   new-window with no popup features          -> a tab, except a Shift+click on a link, which is a new browser window
// Only noopener / noreferrer in the features is not a pop-up request (it says nothing about the window).

const ALIASES = {screenx: 'left', screeny: 'top', innerwidth: 'width', innerheight: 'height'};

/** "width=500, height = 600,noopener" -> Map(width -> 500, height -> 600, noopener -> ''); names lower-cased, aliases folded. */
function tokenizeFeatures(features) {
  const map = new Map();
  const pattern = /([^\s,=]+)(?:\s*=\s*([^\s,=]*))?/g;
  const text = typeof features === 'string' ? features : '';
  let match;
  while ((match = pattern.exec(text))) {
    const name = match[1].toLowerCase();
    map.set(ALIASES[name] || name, match[2] ?? '');
  }
  return map;
}

/** The standard's "parse a boolean feature": empty, yes and true are on, otherwise a non-zero leading integer. */
function featureOn(value) {
  if (value === '' || value === 'yes' || value === 'true') return true;
  const number = /^\s*([+-]?\d+)/.exec(String(value));
  return number ? Number(number[1]) !== 0 : false;
}

/** { popup, noopener } for a window.open() feature string. */
function readFeatures(features) {
  const map = tokenizeFeatures(features);
  const noopener = (map.has('noopener') && featureOn(map.get('noopener'))) || (map.has('noreferrer') && featureOn(map.get('noreferrer')));
  map.delete('noopener'); map.delete('noreferrer');
  const flag = (name, fallback) => (map.has(name) ? featureOn(map.get(name)) : fallback);
  let popup;
  if (!map.size) popup = false;
  else if (map.has('popup')) popup = featureOn(map.get('popup'));
  else popup = !(flag('location', false) || flag('toolbar', false)) || !flag('menubar', false) || !flag('resizable', true) || !flag('scrollbars', false) || !flag('status', false);
  return {popup, noopener};
}

/**
 * details: Electron's window-open details ({disposition, features}). link: the click was on a link the person is pointing at.
 * openInFront: the "Open new tabs in front" setting; a link opened with Ctrl/Cmd-click or a middle click (Chromium's background-tab) then opens in front.
 * Returns {kind: 'tab' | 'popup' | 'window', background, noopener}; 'window' is a new browser window (Shift+click on a link).
 */
function decideWindowOpen(details, {link = false, openInFront = false} = {}) {
  const {popup, noopener} = readFeatures(details?.features);
  const disposition = details?.disposition;
  if (disposition === 'background-tab') return {kind: 'tab', background: openInFront !== true, noopener};
  if (disposition === 'foreground-tab' || disposition === 'default') return {kind: 'tab', background: false, noopener};
  if (popup) return {kind: 'popup', background: false, noopener};
  if (disposition === 'new-window' && link) return {kind: 'window', background: false, noopener: true};
  return {kind: 'tab', background: false, noopener};
}

/** A website's own blob: address (blob:https://…): what URL.createObjectURL gives a page. Chromium decides which page may open it. */
const isPageBlob = url => /^blob:https?:\/\//i.test(String(url ?? ''));

/** The site a website's blob: address belongs to (blob:https://a.example/1d2… -> https://a.example), or '' for anything else. */
function blobOrigin(url) {
  if (!isPageBlob(url)) return '';
  try { const origin = new URL(String(url).slice(5)).origin; return origin === 'null' ? '' : origin; } catch { return ''; }
}

/**
 * 14.7: a page sends its own tab to a PDF it fetched (location.href = its blob: address, or a link to it without target): Chrome shows the file in that
 * tab. Acira lets the tab go there only when the file belongs to the site the tab shows AND that site asked (not a frame of another site inside it). A tab
 * keeps web addresses only, so the address bar goes on naming the page of that same site; a file of another site can never appear under it.
 */
function tabMayOpenBlob(url, pageUrl, initiatorOrigin) {
  const origin = blobOrigin(url);
  if (!origin) return false;
  let page = '';
  try { page = new URL(String(pageUrl ?? '')).origin; } catch { return false; }
  return page === origin && (initiatorOrigin === undefined || initiatorOrigin === null || initiatorOrigin === origin);
}

/**
 * 14.7: a window that a page's pop-up window opens. A web address opens a tab, as before; an empty window or the site's own blob: address (a PDF it
 * fetched, a card it writes) opens one more pop-up window, as it does from a tab: a tab cannot keep either. Anything else is refused.
 */
function routeFromPopup(url) {
  const value = String(url ?? '');
  if (value === 'about:blank' || isPageBlob(value)) return 'popup';
  return /^https?:\/\//i.test(value) ? 'tab' : 'deny';
}

/**
 * 14.7: a pop-up window that only handed over a download shows nothing: nothing ever committed in it (no address), or its first empty page is still
 * empty (no frame, no content written into it). Chrome closes such a window once the download has started; one that shows anything stays.
 */
function popupShowsNothing({url = '', frames = 1, hasContent = false} = {}) {
  if (!url) return true;
  return url === 'about:blank' && frames <= 1 && !hasContent;
}

/**
 * What the browser does with one window-open request, as one answer for main.cjs to carry out.
 * ctx: link (the pointer is on this link), privateTab (a private, Tor or secured tab), tor, sameSession (the tab's own page session is the
 * opener's, so a view made for it can be linked to its opener).
 *   'tab'              a new tab, no opener: a link (a link has none to keep), or noopener
 *   'tab-with-opener'  a new tab whose page keeps window.opener and is what window.open() returns (a script's window.open without noopener)
 *   'popup'            a pop-up window, opener kept (size / position / popup=1 features; also a private or Tor tab's script-opened window,
 *                      since a tab of another session cannot be linked to its opener, about:blank, and a website's blob: address, which a
 *                      tab cannot keep: a portal hands out a PDF it fetched this way)
 *   'window'           a new browser window (Shift+click on a link)
 *   'deny'             anything else that is not a web address
 * background: the tab opens behind the current one. privateTab: carry the opener's privacy to the new tab or window.
 */
function routeWindowOpen(details, {link = false, privateTab = false, tor = false, sameSession = true, openInFront = false, agentHeld = false} = {}) {
  const url = String(details?.url ?? '');
  const web = /^https?:\/\//i.test(url);
  if (!web && url !== 'about:blank' && !isPageBlob(url)) return {route: 'deny', background: false, privateTab};
  const verdict = decideWindowOpen(details, {link, openInFront});
  const privateKind = Boolean(privateTab || tor);
  if (!web) return {route: 'popup', background: false, privateTab};
  if (verdict.kind === 'window') return {route: 'window', background: false, privateTab};
  // R1-ACTSAFE: a pop-up a page an agent run holds opens (a button's window.open(url, '_blank', 'width=420,height=300'); sign-in, payment and checkout
  // pop-ups keep their window and opener: main.cjs does not pass agentHeld for them) is a TAB of the run, not a window: only tabs are on the agent's tab list, so a details window the agent just opened could not be read ("Acira
  // didn't expose the details window in its tab list"). It opens in front of nothing the person sees: the opener is the agent's own tab, and the new tab inherits agentOnly from it.
  // 14.10 (an earlier pass): it opens BEHIND. The agent works in its own tab behind the person's (UX3 b4: no tab the agent opens is brought to the front by us), so a tab opened in front
  // took the person's view to the agent's pop-up and closed the agent side panel of their tab; the run's tab list has it all the same. The same for a new tab of a page the run holds.
  if (verdict.kind === 'popup') return agentHeld && !privateKind ? {route: 'tab', background: true, privateTab} : {route: 'popup', background: false, privateTab};
  if (verdict.noopener || link) return {route: 'tab', background: verdict.background || agentHeld, privateTab};
  if (!privateKind && sameSession) return {route: 'tab-with-opener', background: verdict.background || agentHeld, privateTab};
  return {route: 'popup', background: false, privateTab};
}

/**
 * The size and place of a pop-up window from its feature string, as Chrome opens it: width and height are the page's own area
 * (useContentSize), at least 100 (Chromium's floor) and no larger than the screen; left and top are kept on that screen. A request
 * with no size gets the default window size. workArea is the work area of the opener's display.
 */
function popupBounds(features, workArea, fallback = {width: 640, height: 760}, frame = {width: 0, height: 28}) {
  const map = tokenizeFeatures(features);
  const number = name => { const match = /^\s*([+-]?\d+)/.exec(map.get(name) ?? ''); return match ? Number(match[1]) : null; };
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const area = workArea && workArea.width > 0 && workArea.height > 0 ? workArea : null;
  const maxWidth = area ? Math.max(100, area.width - frame.width) : Infinity, maxHeight = area ? Math.max(100, area.height - frame.height) : Infinity;
  const askedWidth = number('width'), askedHeight = number('height');
  const width = Math.round(clamp(askedWidth ?? fallback.width, 100, maxWidth)), height = Math.round(clamp(askedHeight ?? fallback.height, 100, maxHeight));
  const bounds = {width, height, useContentSize: askedWidth !== null || askedHeight !== null};
  const left = number('left'), top = number('top');
  if (area && left !== null) bounds.x = Math.round(clamp(left, area.x, area.x + area.width - width - frame.width));
  if (area && top !== null) bounds.y = Math.round(clamp(top, area.y, area.y + area.height - height - frame.height));
  return bounds;
}

/**
 * Views made for a window.open() that becomes a tab, kept until that tab's page is built: createWindow hands the view to Chromium (which
 * links it to its opener and starts the navigation), and the tab's page adopts it instead of making a second one.
 */
function createOpenedViews() {
  const claims = new Map();
  return {
    /** Before the tab is made: the next page built takes this view. */
    offer(claim) { claims.set('next', claim); },
    /** After the tab is made: key the claim by the tab, or drop it (and report false) when no tab appeared. */
    settle(claim, tabId) {
      if (claims.get('next') === claim) claims.delete('next');
      if (!tabId) return false;
      if (!claim.taken) claims.set(tabId, claim);
      return true;
    },
    /** Called when a tab's page is built: that tab's view, if it was opened by a page. */
    adopt(tabId) {
      const claim = claims.get(tabId) || claims.get('next');
      if (!claim) return null;
      claims.delete(tabId); if (claims.get('next') === claim) claims.delete('next');
      claim.taken = true;
      return claim.view.webContents.isDestroyed() ? null : claim.view;
    },
    has(tabId) { return claims.has(tabId); },
  };
}

module.exports = {tokenizeFeatures, readFeatures, decideWindowOpen, routeWindowOpen, createOpenedViews, popupBounds, isPageBlob, blobOrigin, tabMayOpenBlob, routeFromPopup, popupShowsNothing};
