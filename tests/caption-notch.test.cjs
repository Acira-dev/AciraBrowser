'use strict';
// Windows, Sidebar mode: the caption buttons' notch (desktop/caption-notch.cjs) shows only while the pointer is along the top of the window.
// The rules are Seamless's top edge (tests/edge-reveal.test.cjs pins those), here on a fake clock with what is new: when it is on, where the pointer shows it,
// that it hides again, the corner, and the poller's plumbing (main's caption overlay hears about it; the interface hears nothing).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { createCaptionNotch, NOTCH, CORNER, TRAVEL, LEAVE } = require('../desktop/caption-notch.cjs');
const { watchChromeEdges, EDGE, GRACE, MIN_VISIBLE } = require('../desktop/edge-reveal.cjs');

const STEP = 16;
const win = { x: 100, y: 50, width: 1200, height: 800 };
const at = (x, y) => ({ x: win.x + x, y: win.y + y });
const away = at(600, 400);
const on = { focused: true, suspended: false, active: true, hidden: true, speed: 'premium', pressed: false, bounds: win };

function rig(extra = {}) {
  const clock = { t: 10_000 }, notch = createCaptionNotch({ now: () => clock.t });
  let shown = false, hidden = true;
  /** Samples every STEP ms for `ms`; `hidden` follows what the notch answered, as main's caption state does. */
  const hold = (point, ms, over = {}) => {
    for (let elapsed = 0; elapsed <= ms; elapsed += STEP) {
      shown = notch.sample({ ...on, ...extra, hidden, ...over, point });
      hidden = !shown;
      if (elapsed + STEP <= ms) clock.t += STEP;
    }
    clock.t += STEP;
    return shown;
  };
  const until = (point, limit, over = {}) => { for (let elapsed = 0; elapsed <= limit; elapsed += STEP) { if (hold(point, 0, over)) return elapsed; } return null; };
  return { hold, until, clock, notch };
}

// OLD RULE this test pinned (13.5 to 14.8): "the notch is the three caption buttons: 138 x 34", and the interface asked the window for 34, so the row grew with the interface size (43 at 125 %, 51 at 150 %). Now: 138 x 24 at every size.
test('the notch is the three caption buttons in one slim row: 138 x 24 (14.9: it was 34, and taller with the interface size), and its corner is a little larger', () => {
  assert.deepEqual(NOTCH, { width: 138, height: 24 });
  assert.ok(CORNER.width > NOTCH.width && CORNER.height >= NOTCH.height);
  const ui = fs.readFileSync(path.join(__dirname, '../src/ui/addressInSidebar.ts'), 'utf8');
  assert.match(ui, /export const NOTCH_HEIGHT = 24;/, 'the interface names the same height');
});

test('hidden while the pointer is in the page; shown while it rests along the top edge, anywhere along it', () => {
  for (const x of [20, 300, 600, 1100]) {
    const r = rig();
    assert.equal(r.hold(away, 600), false, 'pointer in the page');
    const when = r.until(at(x, 3), 600);
    assert.ok(when !== null && when <= 160, `x ${x}: shows after a rest at the top edge (${when} ms)`);
  }
});

test('a pointer that only passes along the top does not show it; one that rests in the 8 px zone does', () => {
  const r = rig();
  assert.equal(r.hold(t => at(50 + t * 1.2, 4), 700), false, 'sweeping along the top is a pass');
  assert.equal(r.hold(at(500, EDGE.top), 400), true, 'a rest at the zone\'s lower edge shows it');
  const lower = rig();
  assert.equal(lower.hold(at(500, EDGE.top + 4), 600), false, 'just below the zone: nothing');
});

// OLD RULE this test pinned (13.5 to 14.8): "it stays while the pointer is on the notch's band, and goes after the pointer has been away for the grace": the band was the row plus the controller's 8 DIP leeway (42 DIP) across the WHOLE window, the grace the top bar's (300 to 400 ms). Now: kept on the buttons or at the edge, for the travel allowance on the way, gone after their own 150 ms.
test('it stays while the pointer is ON the buttons or still at the top edge, not while it rests in the band beside them, and goes soon after the pointer has left (14.9)', () => {
  const r = rig();
  r.hold(at(1000, 3), 300);
  assert.equal(r.hold(at(1150, NOTCH.height - 4), 800), true, 'on the buttons: it stays');
  assert.equal(r.hold(at(600, 4), 800), true, 'back at the top edge, anywhere along it: still asked for');
  assert.equal(r.hold(at(600, NOTCH.height - 4), TRAVEL - 100), true, 'in the band on the way to the buttons: kept for the travel allowance');
  assert.equal(r.hold(at(600, NOTCH.height - 4), 100 + LEAVE.premium.grace + STEP * 3), false, 'resting there (a page\'s own controls are in that band): gone after the allowance and the grace, not kept for ever');
  const away1 = rig();
  away1.hold(at(1000, 3), 300);
  assert.equal(away1.hold(away, LEAVE.premium.grace - STEP * 2), true, 'leaving starts the grace');
  assert.equal(away1.hold(away, LEAVE.premium.minVisible + STEP * 4), false, 'gone once the grace is over: sooner than a bar (the click on the control it covered lands 150 to 450 ms after the pointer)');
  assert.ok(LEAVE.premium.grace < GRACE.top && LEAVE.premium.minVisible < MIN_VISIBLE);
  const below = rig();
  below.hold(at(1000, 3), 300);
  below.hold(at(1150, 10), 300);
  assert.equal(below.hold(at(1150, NOTCH.height + 2), LEAVE.premium.grace + STEP * 3), false, 'just under the buttons (a page control\'s click point): off them, gone');
});

// OLD RULE this test pinned (13.7, and D187 in 14.5 to 14.8): "the corner where the hidden buttons are shows the notch at once, so they are never clicked invisible": one sample anywhere in the corner's 144 x 8 strip showed it, and y 20 under Close was held to be the page's (the hidden overlay was believed 2 DIP tall). Now: at once on the place Windows really keeps for Close (and Restore), after the edge's wait in the rest of the strip.
test('where a button really is under the pointer the notch shows at once; the rest of its corner asks as the top edge does; below the buttons nothing shows (14.9)', () => {
  const r = rig();
  assert.equal(r.hold(away, 200), false);
  const t0 = r.clock.t;
  assert.equal(r.hold(at(win.width - 20, 5), 0), true, 'one sample on Close\'s own 46 x 24: shown');
  assert.equal(r.clock.t - t0 <= STEP, true);
  const low = rig(); low.hold(away, 200);
  assert.equal(low.hold(at(win.width - 20, 20), 0), true, 'y 20 there is still Close (Windows keeps its hit region that tall while hidden): shown, never an unseen button under the pointer');
  const strip = rig(); strip.hold(away, 200);
  assert.equal(strip.hold(at(win.width - 100, 5), 0), false, 'the corner\'s strip left of Close: not at once (a hand that overshoots a page control brings nothing)');
  assert.equal(strip.hold(at(win.width - 100, 5), 160), true, 'a rest there shows it, as anywhere at the top edge');
  const page = rig(); page.hold(away, 200);
  assert.equal(page.hold(at(win.width - 20, 26), 3000), false, 'y 26 under Close (a page control): nothing after 3 s');
  assert.equal(page.hold(at(win.width - 100, 20), 3000), false, 'y 20 left of Close: the page');
  const near = rig();
  assert.equal(near.hold(at(win.width - CORNER.width - 20, 20), 300), false, 'beside the corner (not on the top edge): nothing');
  const max = rig({ maximized: true }); max.hold(away, 200);
  assert.equal(max.hold(at(win.width - 70, 12), 0), true, 'a maximised window: Restore is kept too (92 wide)');
});

test('nothing shows when the window is not in Sidebar mode on Windows (active off), not focused, minimised or fullscreen, or while a button is held', () => {
  for (const over of [{ active: false }, { focused: false }, { suspended: true }, { pressed: true }]) {
    const r = rig();
    assert.equal(r.hold(at(500, 2), 600, over), false, JSON.stringify(over));
  }
});

test('turning the mode off hides it at once', () => {
  const r = rig();
  assert.equal(r.hold(at(500, 2), 400), true);
  assert.equal(r.hold(at(500, 2), 0, { active: false }), false);
  assert.equal(r.notch.active(), false, 'and the poller can go back to its slow look-around');
});

test('a window that moved or resized does not show it from the pointer that was already at the top', () => {
  const r = rig();
  assert.equal(r.hold(at(500, 2), 40), false, 'the dwell has begun');
  assert.equal(r.hold(at(500, 2), 400, { bounds: { ...win, width: 1000 } }), false, 'grabbing the border to resize is not a rest at the edge');
});

// ---- the poller -------------------------------------------------------------------------------------------------------------------
test('the poller shows and hides the notch through item.notchShown, sends the interface nothing, and stays on its fast cadence only while there is work', () => {
  const calls = [], emitted = [], delays = [];
  let timeout = null, mode = { active: true, hidden: true };
  const clock = { t: 5000 };
  const screen = { point: { x: 600, y: 400 }, getCursorScreenPoint() { return this.point; } };
  const bounds = { x: 0, y: 0, width: 1200, height: 800 };
  const w = { isDestroyed: () => false, isFocused: () => true, isMinimized: () => false, isFullScreen: () => false, getContentBounds: () => bounds, on() {} };
  // Sidebar mode on Windows is not Seamless: the controller's own edges are those of the Full view with the sidebar open, which has none.
  const item = { needsLook: () => true, /* 14.5: this test pins the poller's cadence while it looks at a window; a window with nothing to watch now lets it sleep (edge-poller-edges-off.test.cjs) */ window: w, state: { settings: { verticalTabs: true } }, emit: event => emitted.push(event), size: () => ({ topHeight: 6, sideWidth: 240 }), holds: () => ({ top: false, side: false }), edges: () => ({ top: false, side: true }), docked: () => true, suspended: () => false,
    notch: () => mode, notchShown: shown => { calls.push(shown); mode = { active: true, hidden: !shown }; } };
  const app = { whenReady: () => Promise.resolve(), on() {} };
  watchChromeEdges({ app, windows: () => [item], screen, view: () => 'full', now: () => clock.t, schedule: (fn, delay) => { delays.push(delay); timeout = fn; return { unref() {} }; }, cancel() {} });
  const run = ms => { for (let i = 0; i < ms / 16; i++) { clock.t += 16; const fn = timeout; timeout = null; fn(); } };
  return Promise.resolve().then(() => {
    timeout();
    run(160);
    assert.deepEqual(calls, [], 'pointer in the page: nothing');
    assert.equal(delays.at(-1), 16, 'a focused window in the mode is watched at 16 ms');
    screen.point = { x: 400, y: 2 };
    run(240);
    assert.deepEqual(calls, [true], 'the pointer rests at the top: shown, once');
    screen.point = { x: 600, y: 400 };
    run(1400);
    assert.deepEqual(calls, [true, false], 'the pointer went to the page: hidden, once');
    assert.deepEqual(emitted.filter(event => event.type === 'chrome-edge' && (event.top || event.pinned.top)), [], 'the interface is told nothing about the top');
    mode = null;
    run(64);
    assert.equal(delays.at(-1), 250, 'off the mode, with nothing else to watch, the poller idles again');
    mode = { active: false, hidden: false };
    screen.point = { x: 400, y: 2 };
    run(400);
    assert.deepEqual(calls, [true, false], 'inactive: never shown');
  });
});

test('main\'s caption overlay is the notch: floating over the page, opaque in the frame colour, hidden (transparent, buttons guarded) while the pointer is away, and the interface asks for it only on Windows in Sidebar mode', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const main = read('desktop/main.cjs'), app = read('src/App.tsx'), validation = read('desktop/validation.cjs'), ui = read('src/ui/addressInSidebar.ts');
  assert.match(main, /const notch=process\.platform==='win32'&&layout\.captionNotch===true;if\(!notch&&captionNotchShown\)captionNotchShown=false;/);
  // 13.7: hidden unless the notch's watcher or the corner watch (caption-notch.cjs createCaptionCorner, tests/caption-seamless-corner.test.cjs) shows it; Seamless's own hidden state is untouched
  assert.match(main, /floating=layout\.captionFloat===true\|\|notch,hidden=process\.platform==='win32'&&\(notch\?!captionNotchShown&&!captionCornerShown:layout\.captionHidden===true&&!captionCornerShown\)/, 'hidden unless the watcher or the corner watch shows it; Seamless\'s own hidden state is untouched');
  assert.match(main, /const captionBehind=\(\{notch,overPage,tone,color\}\)=>notch\|\|overPage\?\{overlay:'#00000000',box:\{tone\}\}:\{overlay:color,box:null\};/, 'the notch and Seamless\'s floating caption share one look: the overlay clear, the rounded box behind (13.7, chosen in one place)');
  assert.match(main, /notch:\(\)=>process\.platform==='win32'\?\{active:layout\.captionNotch===true,hidden:captionHiddenNow\}:null,notchIsShown:\(\)=>captionNotchShown,notchShown:/);
  assert.match(validation, /'captionHidden','captionNotch','pageDragging'/);
  assert.match(validation, /boolean\(value\.captionNotch,'Caption notch'\)/);
  assert.match(app, /captionNotchWanted\(document\.documentElement\.dataset\.platform \|\| 'darwin', addrWanted, windowFullscreen, addrSide, seamless\)/, '13.5: the setting, not the Full header: Seamless has the notch too (tests/caption-seamless-sidebar-mode.test.ts)');
  assert.match(app, /\.\.\.\(captionNotch \? \{ captionNotch: true, captionHeight: NOTCH_HEIGHT \} : \{\}\)/, 'the notch\'s height replaces the strip\'s, after the ordinary one');
  assert.match(ui, /captionNotchWanted = \(platform: string, sidebarMode: boolean, fullscreen: boolean, side: 'left' \| 'right' = 'left', seamless = false\): boolean => platform === 'win32' && sidebarMode && !fullscreen && \(side === 'left' \|\| seamless\);/);
});
