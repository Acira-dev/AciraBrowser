'use strict';
// D206 (Beta 14.6, a member on Windows: a white flash in a private window when a new page opens). A page view that has not drawn is filled with Electron's default white, and in a private window (dark through the theme)
// that white is what the person sees between the click and the page's first paint: an ordinary window shows its interface's page surface or the picture it holds there, a private one has neither. Chromium covers the
// same moment with the theme's page colour (ContentsWebView::UpdateBackgroundColor), and so does the New Tab page here (main.cjs newTabBackdrop). Now a private page view wears the theme's colour from the moment its document
// starts until the document is parsed (dom-ready; at the latest `maxMs`, a load that failed, or a view that goes away), and then gets the plain default back and has its page's own colour read (page-backing.cjs), as every page does.
// A light theme's colour is the default white: nothing changes there.
const MAX_MS = 3000;

/** `entry` is a page view's record; `colour()` is the theme's opaque page colour; `apply(entry, colour|null)` sets it (null: the default back); `release(entry)` runs after the colour is let go (the page backing reads again). */
function attachPrivateVeil(entry, { colour, apply, release = () => {}, isPrivate = () => true, maxMs = MAX_MS, later = (fn, ms) => setTimeout(fn, ms), cancel = clearTimeout }) {
  const wc = entry?.view?.webContents;
  if (!wc || typeof wc.on !== 'function') return { active: () => false };
  const lift = () => {
    if (!entry.veil) return;
    cancel(entry.veil.timer); entry.veil = null;
    entry.backing = undefined;   // the next backing is applied whatever it was, so the default comes back
    try { apply(entry, null); } catch { /* a view that is going away */ }
    try { release(entry); } catch { /* the page is going away */ }
  };
  const put = () => {
    if (!isPrivate()) return;
    let value; try { value = colour(); } catch { return; }
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value) || value.toLowerCase() === '#ffffff') return;
    if (entry.veil) cancel(entry.veil.timer);
    entry.veil = { colour: value, timer: later(lift, maxMs) };
    entry.veil.timer?.unref?.();
    try { apply(entry, value); } catch { /* a view that is going away */ }
  };
  put();   // the view is new: nothing has drawn yet
  wc.on('did-start-navigation', details => { if (details && details.isMainFrame && !details.isSameDocument) put(); });
  wc.on('did-navigate', () => { if (entry.veil) try { apply(entry, entry.veil.colour); } catch { /* gone */ } });   // the committed document's new frame takes the colour again
  for (const name of ['dom-ready', 'did-fail-load', 'did-stop-loading', 'render-process-gone']) wc.on(name, lift);
  wc.once('destroyed', () => { if (entry.veil) { cancel(entry.veil.timer); entry.veil = null; } });
  return { active: () => !!entry.veil };
}

module.exports = { attachPrivateVeil, MAX_MS };
