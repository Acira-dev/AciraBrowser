'use strict';
/**
 * 14.10 (S2 of the architecture review): a right-click on a page whose menu needs a lookup first (a video's frame, a link under a covering layer:
 * context-commands.cjs withLookup, up to 250 ms) opened its menu whenever the answer came, even when the person had moved on meanwhile: over another tab chosen
 * in the meantime, over a menu opened since, or after Esc. One wait per window: the newest right-click is the only one that may still open, and it opens only when
 *  - no newer right-click, Esc in its page, or other reason (`cancel`) came after it;
 *  - the window's current tab is still the one it was when the click came;
 *  - no Acira popup opened since (one that was open and has closed is fine: the click itself closes it);
 *  - its page still shows the document that was clicked.
 * `begin` is called at the click with what the window shows then, `settle` with the same facts once the lookup has answered: it says whether to open the menu.
 */
function createPageMenuWait() {
  let serial = 0, waiting = null;
  return {
    /** A right-click that waits for a lookup: { owner (the page's webContents id), tabId (the window's current tab), overlay (the popup open now, if any), url }. */
    begin(facts) { waiting = { id: ++serial, ...facts }; return waiting.id; },
    /** Esc in a page (owner given: only that page's wait), or anything else that makes a waiting menu stale. */
    cancel(owner) { if (waiting && (owner === undefined || waiting.owner === owner)) waiting = null; },
    /** The lookup answered: true when its menu may open now. Either way the wait is over. */
    settle(id, now) {
      const was = waiting; if (!was || was.id !== id) return false;
      waiting = null;
      if (!now || now.tabId !== was.tabId || now.url !== was.url) return false;
      if (now.overlay != null && now.overlay !== was.overlay) return false;
      return true;
    },
    /** For tests: whether a right-click is waiting. */
    pending: () => waiting !== null,
  };
}
module.exports = { createPageMenuWait };
