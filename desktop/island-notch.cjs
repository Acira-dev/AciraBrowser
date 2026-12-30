'use strict';

// The island at the top of the Mac's own screen (15.1; founder, 29 Dec: "right click it and put it attached to the Mac above"). Only on a Mac whose screen has a camera housing, and only when it was asked for. The
// island's page is the same one as over a website (island-view.cjs); here it stands in a small see-through panel of its own, so it is there while another app is in front.
//   - there are two kinds of screen, told apart by shape (`kindOf`), never by model. A notch: the shape hangs from it, over the menu bar's empty middle. A round camera (the newest MacBook Pro): macOS keeps an
//     island of its own there and opens it when it likes, so ours never stands in that place: it floats below the menu bar, and in a window level under it, so whatever macOS opens there lies over ours. Below the
//     menu bar is also where a window's own top bar is: while a window of ours is in front and lies there, the island stays in it (it would cover the address), and comes out when another app is in front;
//   - what is there is read from AppKit (mac-material.mm `notches`), in points of that screen;
//   - the panel never becomes the key window and never brings Acira forward by itself; it is as large as what is drawn in it, so the menus beside it stay the menu bar's;
//   - it lives as long as the island's page stands in it: nothing to show, no panel;
//   - no such screen any more (a closed lid), the window on another screen, or another window's island already there: the island is back in its window. The interface is told, and returns by itself.
// Pure of Electron's globals, driven with fakes in tests/island-notch.test.cjs.
/** The gap between the screen's two free top corners, as a share of its width: a notch takes 11 to 12 %, the round camera about 4 % (read by others on 1800 points; nobody here has seen one), whatever the resolution.
 * The limit lies half way. Narrower than `least`, wider than `most`, or not in the middle is no camera at all. */
const SHARE = { least: .015, limit: .075, most: .2, aside: .05 }, SETTLE = 600, REST = 250, TURN = 500, ROOM = { aside: 160, below: 40 };
function kindOf(row, width) {
  if (![row?.x, row?.width, row?.height, width].every(Number.isFinite) || width <= 0 || row.height < 10 || row.height > 80) return null;
  const share = row.width / width; if (share < SHARE.least || share > SHARE.most || Math.abs(row.x + row.width / 2 - width / 2) > width * SHARE.aside) return null;
  return share < SHARE.limit ? 'camera' : 'notch';
}
/** All windows' islands: only one can stand at the top, and it stays as long as it shows something. `last`: the window used last, whose island goes first; `cameras`: the screens once seen with the small gap (macOS's own island may widen it, a notch never shrinks). */
const SHARED = { holder: null, last: null, all: new Map(), cameras: new Set() };
function createIslandNotch({ BaseWindow, screen, Menu = null, tm = id => id, notches = () => [], supported = process.platform === 'darwin', emit = () => {}, owner = () => null, listen = (name, run) => screen.on(name, run), shared = SHARED, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const me = { get window() { return window; } }; let window = null, level = '', told, last = null, heard = false, gone = false, away = false;
  const alive = () => !!window && !window.isDestroyed();
  /** The screen with the camera housing, and what is there (points of that screen, from its top left corner). */
  function find() {
    if (!supported || gone) return null;
    let rows = []; try { rows = notches() || []; } catch { return null; }
    if (!Array.isArray(rows) || !rows.length) return null;
    const displays = screen.getAllDisplays();
    for (const row of rows) {
      if (!row) continue; const display = displays.find(item => item.id === row.id) ?? displays.find(item => item.internal && Math.abs(item.bounds.width - row.screen) < 1); if (!display) continue;
      const { bounds, workArea } = display, seen = kindOf(row, bounds.width); if (!seen) continue;
      if (seen === 'camera') shared.cameras.add(display.id);
      const kind = shared.cameras.has(display.id) ? 'camera' : seen, bar = workArea ? workArea.y - bounds.y : 0;
      // `top`: what lies below the menu bar and below the camera, where the camera's kind may begin
      return { display, bounds, notch: { kind, x: row.x, width: row.width, height: row.height, screen: bounds.width, ...(kind === 'camera' ? { top: Math.max(row.height, bar > 0 && bar < 100 ? bar : 0) } : {}) } };
    }
    return null;
  }
  /** A window of ours is in front and lies where a round camera's island floats. */
  function covered(at) {
    if (at.notch.kind !== 'camera') return false;
    const front = BaseWindow.getFocusedWindow?.(); if (!front || front.isDestroyed() || front === window || front === shared.holder?.window) return false;
    const box = front.getBounds(), x = at.bounds.x + at.notch.x + at.notch.width / 2, y = at.bounds.y + at.notch.top;
    return box.x < x + ROOM.aside && box.x + box.width > x - ROOM.aside && box.y < y + ROOM.below && box.y + box.height > y;
  }
  /** This window's island may stand there: its window is on that screen, no other window's island is up there, and it would not cover us. */
  function free(at) {
    if (shared.holder && shared.holder !== me || covered(at)) return false;
    const win = owner(); if (!win || win.isDestroyed() || !screen.getDisplayMatching) return true;
    return screen.getDisplayMatching(win.getBounds())?.id === at.display.id;
  }
  const info = (at = find()) => at ? { ...at.notch, here: free(at) } : null;
  function look() {
    if (!heard || gone) return; const at = find(), now = info(at), key = JSON.stringify(now);
    if (alive()) { if (now?.here) { if (last) put(at); if (away) { away = false; show(true); } } else if (window.isVisible()) { away = true; show(false); } }   // nothing is left hanging where there is no place any more; and where the screens were moved about, it goes along
    if (key === told) return; told = key; emit({ type: 'island', notch: now });
  }
  const waits = new Map(), stop = name => { if (waits.has(name)) clearTimer(waits.get(name)); waits.delete(name); };
  const again = (name, ms) => { stop(name); waits.set(name, setTimer(() => { waits.delete(name); look(); }, ms)); };
  /** Screens came, went or changed: at once, and once more when AppKit has settled too. */
  function changed() { look(); again('settle', SETTLE); }
  /** A window of ours was moved, came to the front or left it: looked at when that has come to rest, first by the one that was used last. */
  const rested = () => { if (heard && !gone) again('rest', REST + (!shared.last || shared.last === me ? 0 : TURN)); };
  const stirred = () => { for (const one of [...shared.all.values()]) one.rested(); };
  /** The interface asks once; from then on it is told. */
  function ask() {
    if (supported && !heard && !gone) {
      heard = true; shared.all.set(me, { look, rested });
      for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) listen(name, changed);
      const win = owner(); if (win && !win.isDestroyed()) { for (const name of ['move', 'resize', 'blur']) win.on(name, stirred); win.on('focus', () => { shared.last = me; stirred(); }); }
    }
    const now = info(); told = JSON.stringify(now); return now;
  }
  function hold(on) { if ((shared.holder === me) === on) return; shared.holder = on ? me : null; for (const [other, one] of [...shared.all]) if (other !== me) one.look(); }

  function made(kind) {
    if (!alive()) {
      // `enableLargerThanScreen` is what lets a window stand over the menu bar's own strip; a panel takes clicks without taking the keyboard from the app in front
      window = new BaseWindow({ type: 'panel', x: 0, y: 0, width: 40, height: 40, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, roundedCorners: false, resizable: false, movable: false,
        minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: true, acceptFirstMouse: true, enableLargerThanScreen: true, hiddenInMissionControl: true, title: '' }); level = '';
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });   // the Dock icon stays: without the second word Electron turns the app into one without a Dock icon
    }
    const wanted = kind === 'camera' ? 'floating' : 'pop-up-menu'; if (level !== wanted) { level = wanted; window.setAlwaysOnTop(true, wanted); }
    return window;
  }
  function put(at) {
    const win = made(at.notch.kind), bounds = { x: at.bounds.x + last.x, y: at.bounds.y + last.y, width: last.width, height: last.height }, was = win.getBounds();
    if (['x', 'y', 'width', 'height'].some(key => was[key] !== bounds[key])) win.setBounds(bounds, false);
    return win;
  }
  /** Where the page's rectangle stands (points of that screen). The panel to put the page in, or null when there is no place for it any more. */
  function place(rect) {
    const at = find(); if (!at || !free(at)) { close(); return null; }
    last = rect; away = false; hold(true); return put(at);
  }
  function show(on) { if (!alive()) return; if (on) { if (!window.isVisible()) window.showInactive(); } else if (window.isVisible()) window.hide(); }
  /** A right-click on it: the Mac's own menu, as everything has at the menu bar. Answers what was chosen; the interface does it. */
  function menu() { return new Promise(done => { if (!Menu || !window || window.isDestroyed()) { done(null); return; } const pick = answer => () => done(answer); Menu.buildFromTemplate([{ label: tm('island.toWindow'), click: pick('window') }, { type: 'separator' }, { label: tm('island.turnOff'), click: pick('off') }]).popup({ window, callback: () => setImmediate(() => done(null)) }); }); }
  function close() { const was = window; window = null; last = null; if (was && !was.isDestroyed()) was.destroy(); hold(false); }
  /** Its window has closed. */
  function dispose() { close(); gone = true; stop('settle'); stop('rest'); shared.all.delete(me); if (shared.last === me) shared.last = null; }
  return { ask, info, menu, place, show, close, dispose, get window() { return window; } };
}
module.exports = { createIslandNotch, kindOf };
