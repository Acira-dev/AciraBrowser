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
    if (!entry.veil || entry.veil.untilPaint) return;   // the first-paint cover below is lifted by its own rule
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

// 14.8 (testers on Windows and Linux, and the same moment measured on a Mac): in a DARK interface, no new page view shows white before its page's own first paint. A page
// that sends its head and an empty body first (many do) has Chromium draw the view's blank canvas, which is white, until the words arrive: on 14.7, a dark page whose
// body came 1.2 s later was white for those 1.2 s in a new tab, from a link, waking from sleep and into a split. Chromium takes the view's colour as that blank canvas, so
// every new view of an ordinary window wears the theme's page colour from the moment it is made until its page has drawn content (the page's own report, the same that
// tells the interface there is something to see: page-input-preload.cjs). Then it gets the plain default back, and its page's own colour is read (page-backing.cjs).
// A page with its own background never shows this colour once it has painted; a page that declares none is never seen on it: before its first frame its own side puts
// the engine's canvas colour under it (page-input-preload.cjs), so it goes from this colour straight to its own white page in one frame.
// Lifted too: a while after loading has stopped with nothing contentful, on a failed or gone page, and at the latest `maxMs`. Only a view's FIRST page is covered: later
// pages of the same view are Chromium's to hold (the page left stays on screen), and colouring under it would change the page that is still shown.
// A light interface, whose page colour is light: nothing is done at all.
const PAINT_MAX_MS = 12000, SETTLE_MS = 1000;
/** Whether this "#rrggbb" is a dark page colour: its luminance under a third of white's. */
const darkColour = value => /^#[0-9a-f]{6}$/i.test(value || '') && [.2126, .7152, .0722].reduce((sum, weight, i) => sum + weight * parseInt(value.slice(1 + i * 2, 3 + i * 2), 16), 0) < 85;

/** The covered views, by their contents, for the page's own question. */
const covers = new WeakMap();
/** A page's synchronous question, asked inside the frame that is about to draw on no background of its own (page-input-preload.cjs): is its view wearing this cover?
 *  The page waits for the answer, so this one ALWAYS gives it, whoever asks and whatever goes wrong. */
function answerCovered(event) {
  let covered = false;
  try {
    const known = covers.get(event.sender);
    if (known && known.entry.veil === known.mine && event.senderFrame === event.sender.mainFrame) { known.mine.asked = true; covered = true; }
  } catch { /* a view that is going away: not covered */ }
  event.returnValue = covered;
}

/** `entry` is a NEW page view's record; `colour()`, `apply` and `release` as above. Returns { drawn(), active() }, or null when there is nothing to do. */
function attachFirstPaintVeil(entry, { colour, apply, release = () => {}, maxMs = PAINT_MAX_MS, settleMs = SETTLE_MS, later = (fn, ms) => setTimeout(fn, ms), cancel = clearTimeout }) {
  const wc = entry?.view?.webContents;
  if (!wc || typeof wc.on !== 'function' || entry.veil) return null;
  let value; try { value = colour(); } catch { return null; }
  if (!darkColour(value)) return null;
  const mine = { colour: value, untilPaint: true, timer: null, settle: null, asked: false };
  const lift = () => {
    if (entry.veil !== mine) return;
    cancel(mine.timer); cancel(mine.settle); entry.veil = null;
    entry.backing = undefined;   // the next backing is applied whatever it was, so the default comes back
    try { apply(entry, null); } catch { /* a view that is going away */ }
    // a page with no background of its own put the engine's canvas colour under itself for this moment (page-input-preload.cjs): now it may take it out
    if (mine.asked) try { wc.send('acira:page-uncovered'); } catch { /* the page is going away */ }
    try { release(entry); } catch { /* the page is going away */ }
  };
  entry.veil = mine;
  covers.set(wc, { entry, mine });
  mine.timer = later(lift, maxMs); mine.timer?.unref?.();
  try { apply(entry, value); } catch { /* a view that is going away */ }
  wc.on('did-navigate', () => { if (entry.veil === mine) try { apply(entry, mine.colour); } catch { /* gone */ } });   // the committed document's new frame takes the colour again
  wc.on('did-start-navigation', details => { if (entry.veil === mine && details && details.isMainFrame && !details.isSameDocument) { cancel(mine.settle); mine.settle = null; } });
  wc.on('did-stop-loading', () => { if (entry.veil === mine) { cancel(mine.settle); mine.settle = later(lift, settleMs); mine.settle?.unref?.(); } });
  wc.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame !== false && code !== -3) lift(); });   // -3: given up for another load (a redirect)
  wc.on('render-process-gone', lift);
  wc.once('destroyed', () => { if (entry.veil === mine) { cancel(mine.timer); cancel(mine.settle); entry.veil = null; } });
  return { drawn: lift, active: () => entry.veil === mine };
}

module.exports = { attachPrivateVeil, MAX_MS, attachFirstPaintVeil, answerCovered, darkColour, PAINT_MAX_MS, SETTLE_MS };
