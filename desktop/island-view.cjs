'use strict';

// The island's own view (15.1): the small pill at the top of the window that opens into a card (src/features/island). The interface view lies UNDER the page, so what the island draws over a page needs a view
// above it. It is not a second interface: the interface opens an empty page of its own (`window.open('about:blank', 'acira-island')`), Chromium keeps it in the interface's own process (the same origin, an
// opener), and the interface draws into it. So there is no new process, no preload and no bridge in it: what is pressed there runs in the interface, which asks main as ever.
//   - it exists only while the interface holds it: made on the interface's ask, gone with `window.close()`, with the interface's own reload and with the window;
//   - it is exactly as large as what it draws (`place`), so no click beside the island is lost; it stands above the pages and under the pop-ups;
//   - it never takes the keyboard by itself; after a press in it the keyboard goes back to the page (`focus-back`).
// Pure of Electron's globals: main hands them in, and a test drives it with fakes (tests/island-view.test.cjs).
const NAME = 'acira-island', ADDRESS = 'about:blank';
/** How far under the edge the pointer counts as near while the island is tucked away, and how far beside it, interface px. */
const NEAR = { below: 14, beside: 28 };

function createIslandView({ WebContentsView, window, above = () => null, scale = () => 1, emit = () => {}, activePage = () => null, focusPage = () => {}, onKey = () => {}, cursor = () => null, pointer = () => undefined, suspended = () => false, notch = null, clipboard = null }) {
  let view = null, placed = null, watched = null, zone = null, home = null;   // home: the window's own content view, or the notch panel's (island-notch.cjs)
  const alive = v => !!v && !!v.webContents && !v.webContents.isDestroyed();
  const parent = () => { const win = window(); return win && !win.isDestroyed() ? win.contentView : null; };

  /** The interface's window.open: this one name and address, one at a time; everything else stays refused. */
  function open(details) {
    if (!details || details.frameName !== NAME || details.url !== ADDRESS || !parent()) return { action: 'deny' };
    close();
    return { action: 'allow', createWindow: options => {
      const made = new WebContentsView({ webContents: options.webContents }), contents = made.webContents;
      view = made; placed = null; visible = false;
      made.setBackgroundColor('#00000000'); made.setVisible(false);
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', event => event.preventDefault());
      contents.on('before-input-event', (event, input) => { if (input && input.key === 'Escape') return; onKey(contents, event, input); });   // Escape closes the card, here, and nothing in the page
      contents.on('destroyed', () => { if (view === made) { view = null; drop(made); } });
      resize();
      return contents;
    } };
  }
  function resize() { if (!alive(view)) return; const contents = view.webContents; try { contents.setZoomMode('isolated'); contents.setZoomFactor(scale()); } catch { /* not ready yet: dom-ready sets it */ } contents.once('dom-ready', () => { try { contents.setZoomFactor(scale()); } catch { /* gone */ } }); }
  function drop(which) { unwatch(); placed = null; const was = home; home = null; try { (was ?? parent())?.removeChildView(which); } catch { /* the window is going */ } notch?.close(); }

  /** Where it stands: window px of the interface. Above every page, under the pop-up layer. Null: hidden, still held. */
  function place(rect, inNotch) {
    if (!alive(view)) return false;
    if (!parent()) return false;
    if (!rect) { placed = null; refresh(); return true; }
    const k = scale(), x = Math.round(rect.x * k), y = Math.round(rect.y * k);
    const bounds = { x, y, width: Math.max(1, Math.round((rect.x + rect.width) * k) - x), height: Math.max(1, Math.round((rect.y + rect.height) * k) - y) };
    if (inNotch) {
      const panel = notch?.place(bounds); if (!panel) return false;
      if (home !== panel.contentView) { panel.contentView.addChildView(view); home = panel.contentView; placed = null; }
      if (!placed || placed.width !== bounds.width || placed.height !== bounds.height) view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
      placed = bounds; refresh(); return true;
    }
    home = parent(); raise();
    if (!placed || ['x', 'y', 'width', 'height'].some(key => placed[key] !== bounds[key])) view.setBounds(bounds);
    placed = bounds; refresh();
    return true;
  }
  /** On screen while it has a place and no page is in full screen. */
  let visible = false;
  function refresh() { if (!alive(view)) return; const docked = !!home && home !== parent(), next = !!placed && !suspended(); if (next !== visible) { visible = next; view.setVisible(next); } if (docked) notch.show(next); }
  /** Is the pointer on it? Asked once, when a card was opened from the bar and its page has heard nothing yet. `pointer`: a window system that does not say where the pointer is (Wayland, pointer-point.cjs): the
   *  window's own last pointer event, in window px, or null, nobody knows, and then the card stays until its page hears the pointer leave. */
  function over() { const own = pointer(), at = own === undefined ? cursor() : own, win = window(); if (own === null) return null; if (!at || !placed || !win || win.isDestroyed()) return false; const box = own === undefined ? win.getContentBounds() : { x: 0, y: 0 }, x = at.x - box.x, y = at.y - box.y; return x >= placed.x && y >= placed.y && x < placed.x + placed.width && y < placed.y + placed.height; }
  /** Over the pages, under the pop-ups. Reordered only when it is not there already. */
  function raise() {
    const host = parent(); if (!host || !alive(view) || home !== host) return;
    const top = above(), kids = host.children, at = kids.indexOf(view), limit = top ? kids.indexOf(top) : -1;
    if (limit < 0) { if (at !== kids.length - 1 || at < 0) host.addChildView(view); return; }
    if (at < 0 || at !== limit - 1) host.addChildView(view, at >= 0 && at < limit ? limit - 1 : limit);
  }

  // ── Tucked away: the page's own pointer says when somebody comes near (no polling; nothing is listened to otherwise) ──
  function unwatch() { if (!watched) return; const { contents, heard } = watched; watched = null; zone = null; try { contents.off('before-mouse-event', heard); } catch { /* gone */ } }
  function watch(rect) {
    unwatch();
    const page = rect && activePage(); if (!page || !alive(page.view)) return false;
    const contents = page.view.webContents, k = scale(), at = page.view.getBounds();
    zone = { left: (rect.x - NEAR.beside) * k - at.x, right: (rect.x + rect.width + NEAR.beside) * k - at.x, bottom: (rect.y + rect.height + NEAR.below) * k - at.y };
    const heard = (_event, mouse) => {
      if (!zone || mouse.type !== 'mouseMove' || mouse.y > zone.bottom || mouse.x < zone.left || mouse.x > zone.right) return;
      unwatch(); emit({ type: 'island', near: true });
    };
    contents.on('before-mouse-event', heard); watched = { contents, heard };
    return true;
  }

  function close() { const was = view; view = null; if (!was) { unwatch(); return; } drop(was); try { if (alive(was)) was.webContents.close(); } catch { /* gone */ } }
  function command(c) {
    if (c.action === 'place') return place(c.rect ?? null, c.notch === true);
    if (c.action === 'notch') return notch?.ask() ?? null;
    if (c.action === 'menu') return notch?.menu() ?? null;
    if (c.action === 'watch') return watch(c.rect ?? null);
    if (c.action === 'focus-back') { if (alive(view) && view.webContents.isFocused()) focusPage(); return true; }
    if (c.action === 'over') return over();
    if (c.action === 'copy') { if (!clipboard || typeof c.text !== 'string') return false; clipboard.writeText(c.text); return true; }   // a code: the island's page has no keyboard, so Chromium lets it copy nothing
    if (c.action === 'close') { close(); return true; }
    return false;
  }
  /** Its window has closed. */
  const dispose = () => { close(); notch?.dispose?.(); };
  return { open, command, raise, resize, refresh, close, dispose, isOurs: contents => alive(view) && view.webContents === contents, get view() { return view; }, get placed() { return placed; }, get watching() { return !!watched; } };
}
module.exports = { createIslandView, ISLAND_NAME: NAME, NEAR };
