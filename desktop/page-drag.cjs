'use strict';
// 14.9 (a Windows 14.8 report, 7 Dec): Teams made its whole page a drag area (`-webkit-app-region: drag`). In Acira's frameless window Electron makes a
// page view's drag area the window's own title bar (WebContentsView::NonClientHitTest answers HTCAPTION; on the Mac the same area moves the window), so a press
// anywhere in the page picked up the window, a double click maximised it, and the sign-in form could not be used.
//
// A website never moves Acira's window. Every document of a view that shows a website gets one user-origin rule that puts the drag area back to its
// initial value, `none`, from its commit on ('did-navigate'; a view adopted with its page already in it gets it at once). A user-origin !important rule wins
// over all a page can write: its own rules, its !important, inline style, a rule set by script later, a shadow root, a ::before box.
//
// `initial`, not `no-drag` (nor `none`): Blink (156, WindowDrag::ApplyValue) takes any explicit value as a drag region and flags the document, so with
// `no-drag` every site would send one rectangle per box to the browser on each layout and scroll. The initial value is applied by ApplyInitial, flags nothing,
// and a page without drag areas costs what it cost before. `window-drag` is the property `app-region` stands for; both are set.
//
// Acira's own interface (acira-browser-ui://) is never given it: its top bar and sidebar drag the window as before.
const CSS = '*,*::before,*::after{-webkit-app-region:initial!important;window-drag:initial!important}*::backdrop{-webkit-app-region:initial!important;window-drag:initial!important}';

const kept = new WeakSet();

/** Keeps the pages a view shows from dragging the window. Safe to call more than once for the same contents (a view a tab adopts from a peek, a side panel
 *  or a link was kept where it was made). */
function keepWindowFromPage(contents) {
  if (!contents || kept.has(contents)) return false;
  try { if (contents.isDestroyed()) return false; } catch { return false; }
  kept.add(contents);
  const apply = () => {
    try {
      if (contents.isDestroyed()) return;
      const done = contents.insertCSS(CSS, { cssOrigin: 'user' });
      if (done && typeof done.catch === 'function') done.catch(() => {});
    } catch { /* a view with no page yet: its first commit brings it */ }
  };
  contents.on('did-navigate', apply);
  apply();
  return true;
}

module.exports = { keepWindowFromPage, PAGE_DRAG_CSS: CSS };
