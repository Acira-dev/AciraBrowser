'use strict';
// Moving between tabs (15.1): how a page arrives when the tab on screen changes. What moves, and when nothing does, is desktop/tab-travel-plan.cjs (pure); this carries it out. Nothing waits for it: the arriving page is
// shown, has the keyboard and hears presses at the moment it always did.
//
// TWO WAYS, both stepped by main on the page mover's own clock (page-motion.cjs).
//   A change of tab, a New Tab, a link in front: THE LIVE PAGES MOVE. The arriving page slides in over the one being left, or the one being left slides off over the arriving one (slideWay). No picture is taken, so the first
//   frame is there when it always was, and a playing video goes on. The page being left is hidden when the movement is over. main.cjs sees a page on the move as in any glide (`entry.boundsTimer`): a placement asked for
//   meanwhile ends it and is made.
//   A picture chosen in All open tabs, a tab that closes: something GROWS OR GETS SMALLER, which a web page's view cannot. That is a picture of the page in a native ImageView over the page area. It is in the same frames as
//   the pages (one compositor draws them all), so no page of ours has to be kept for it and nothing has to be waited for. A chosen picture starts at once as the small one the panel showed (`small`); the sharp one, taken
//   meanwhile, replaces it on the way.
//
// NOTHING IS KEPT: the picture, the veil and the shade are made when a movement starts and gone when it ends. A picture is taken only for a movement (never while the setting, the motion setting or Reduce motion
// turns it off), and forgetPictures() drops the one there is.
//
// A close never waits for its picture. It is asked for on the press of the close button, or with Cmd/Ctrl+W, and the interface draws the close ahead of main in both (src/runtime/client.ts): the next page comes under the
// closing one, which goes only once its picture lies over it, and that stays whole until the page has said that it may go (a page that asks "Leave without saving?" comes back with nothing having moved). Cmd (Ctrl) going
// down takes a picture too, 5 ms of the graphics process: W uses it when it is younger than SPARE_FRESH_MS, or when the one taken then is late; the next other key, Cmd going up or a second drops it. When no picture is there by the time the next page is, the change is a clean cut, as it always was. So is every other close (a page that closes itself).
// Another tab asked for ends a movement at once: the page asked for last is simply shown. A press on the page being left ends it too and goes on to the arriving page.
const { planTravel, listSide, slideWay, boxes, reachOf, SPRINGS, VEIL, BURST_MS } = require('./tab-travel-plan.cjs');
const { springAt, springSettle } = require('./page-motion.cjs');
const HOLD_MS = 90, WAIT_MS = 1500, CLOSE_LATE_MS = 900, SOON_MS = 600, PRESS_MS = 1500, AHEAD_MS = 50, COVER_MS = 60, SPARE_MS = 1000, SPARE_FRESH_MS = 300, ANSWER_MS = 34;
/** Pixels of a picture that are converted in one go, and the pause between two (sharpen). */
const STRIP = 400000, STRIP_PAUSE_MS = 4;
/** The next page has this long to draw before the closing one gets smaller over it. */
const DRAWN_MS = 80;
/** So near its full width a picture is drawn with its own pixels. */
const NEAR = 12;
/** The soft edge under the arriving page: how far it reaches over the page being left, and how dark it is at the edge. */
const SHADE = 24, SHADE_DARK = .15;
/** The roundness of a picture on its way when the page itself has none (tabs along the top, Seamless), and the smallest box that can be rounded. */
const ROUND = 12;

const same = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const mix = (a, b, k) => a + (b - a) * k;
const black = alpha => `#${Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, '0')}000000`;

/** `pages`: tab id -> { view }. `interfaceView`: the browser's own interface. `area(tabId)`: where that tab's page stands now, { bounds, radius }. `place(state)`: { order, vertical, side, rtl } of the tab list.
 * `focus(contents)`: gives a page the keyboard. `clock`: the page mover's clock (page-motion.cjs). `frame()`: ms between two frames of the display. `hidden(id)`: the page being left is hidden now. `small(id)`: the small
 * picture of a tab that is kept anyway (tab-card.cjs), as a data address. */
function createTabTravel({ View, ImageView, nativeImage, getWindow, pages, interfaceView = () => null, area, place = () => ({}), focus = () => {}, on = () => false, inFront = () => true, busy = () => false,
  speed = () => 'premium', surface = () => '#ffffff', frame = () => 1000 / 60, hidden = () => {}, small = () => null, clock = { now: () => performance.now(), later: (fn, ms) => setTimeout(fn, ms), cancel: id => clearTimeout(id) }, log = null, modifier = process.platform === 'darwin' ? 'Meta' : 'Control', redraws = process.platform !== 'darwin', covers = process.platform !== 'win32' }) {
  const now = () => clock.now(), later = (fn, ms) => clock.later(fn, ms), cancel = id => { if (id) clock.cancel(id); };
  let job = null, seq = 0, lastAt = -Infinity, disposed = false, pick = null, catching = null, ahead = null, spare = null, spareAt = -Infinity;
  const live = entry => !!entry && !!entry.view.webContents && !entry.view.webContents.isDestroyed();
  const say = (what, extra) => log?.('travel', what, extra ?? '');
  const specOf = kind => ({ duration: SPRINGS[kind][speed() === 'fast' ? 'fast' : 'premium'], bounce: 0 });
  const wanted = () => !disposed && on() && inFront() && !busy();
  const parentView = () => { const win = getWindow(); return win && !win.isDestroyed() ? win.contentView : null; };

  const interfaceContents = () => { const wc = interfaceView()?.webContents; return wc && !wc.isDestroyed() ? wc : null; };
  /** Puts `entry`'s view directly over (or, with `below`, directly under) `other`'s, when it is not on that side of it already. A page out of the window is put back by page-frames.cjs. */
  const stack = (view, other, below = false) => {
    const parent = parentView(), i = parent.children.indexOf(view), at = parent.children.indexOf(other); if (at < 0 || i < 0) return;
    if (below ? i > at : i < at) parent.addChildView(view, at);
  };
  /** `view` directly over `other`, whether it is in the window already or not. */
  function put(view, other) { const parent = parentView(), at = parent.children.indexOf(other), i = parent.children.indexOf(view), slot = i >= 0 && i < at ? at : at + 1; if (at >= 0 && i !== slot) parent.addChildView(view, slot); }
  const topPage = () => { const { children } = parentView(); let top = interfaceView(); for (const entry of pages.values()) if (children.indexOf(entry.view) > children.indexOf(top)) top = entry.view; return top; };
  /** A native view of its own layer (a blur of nothing gives it one): without that it would be painted under every web page. */
  const own = view => { view.setBackgroundBlur?.(0); view.setVisible(false); return view; };

  /** The state changed. Decides the movement; the pages are changed by the layout, as always (present, below). Called before that layout. */
  function onState(previous, state, action = null) {
    if (previous.activeTabId === state.activeTabId) return false;
    const { order = [], vertical = false, side = 'left', rtl = false } = place(state), t = now(), last = lastAt; lastAt = t;
    if (job && job.kind === 'close' && !job.early && (!job.to || job.to === state.activeTabId) && job.from === previous.activeTabId) {
      const j = job, there = state.tabs.find(tab => tab.id === state.activeTabId);
      if (!there || state.windowUi?.split || previous.activeWorkspaceId !== state.activeWorkspaceId || previous.activeBrowserProfileId !== state.activeBrowserProfileId) { finish('no way'); return false; }
      Object.assign(j, listSide(vertical, side), { to: there.id, toWeb: there.contentKind === 'web' }); return true;
    }
    if (job) finish('another tab');
    if (!wanted()) return false;
    const box = area(previous.activeTabId), plan = box && planTravel({ previous, state, order, vertical, side, rtl, now: t, lastAt: last, origin: originOf(action, box.bounds) });
    if (!plan || plan.kind === 'close' || box.bounds.width < 240 || box.bounds.height < 200) return false;
    const web = (from, id) => from.tabs.find(tab => tab.id === id)?.contentKind === 'web', slides = plan.kind !== 'pick', first = slides ? null : shotOf(smallOf(plan.to), true);
    if (!slides && !(first && live(pages.get(plan.to)))) return false;
    const j = job = { ...plan, slides, id: ++seq, at: t, area: box.bounds, radius: box.radius, toWeb: web(state, plan.to), fromWeb: web(previous, plan.from), leaving: null, asked: false, loaded: false, going: false, timer: null };
    j.timer = later(() => { if (job === j && !j.going) finish('late'); }, WAIT_MS);
    if (!slides) { j.shot = first; j.loaded = true; const entry = pages.get(j.to); if (settled(entry, j)) take(j, entry); }
    say('plan', `${j.kind} ${j.axis || ''}${j.sign || ''}`);
    return true;
  }
  /** The picture that was just chosen in All open tabs, inside `bounds`; null for every other change. */
  function originOf(action, bounds) {
    if (!pick || action?.type !== 'tab.select' || action.id !== pick.id || now() - pick.at >= 500) return null;
    const { rect } = pick; pick = null; return { rect: { ...rect, x: rect.x - bounds.x, y: rect.y - bounds.y } };
  }
  /** A picture was chosen in All open tabs: `rect` is where it stands in the window. `covers`: a native picture is known to lie over the web pages here (macOS and Linux: seen in the window as the system draws it, 29 Dec 2026).
   * Where nobody has seen it (Windows) the live pages slide instead: under the pages the picture would leave the old page standing until the movement is over. A closing one under them would simply be a cut, so that stays. */
  const picked = (id, rect) => { if (covers) pick = { id, rect, at: now() }; };
  const smallOf = id => { const address = small(id); if (!/^data:image\//.test(address || '')) return null; try { return nativeImage.createFromDataURL(address); } catch { return null; } };

  // --- both ways: one step after the other -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
  /** Steps `draw(k)` along the spring until less than `rest` pixels of the way are left, on the display's own frames. `every()` runs with each step. */
  function run(j, reach, rest, draw, alive, every = () => {}) {
    const spec = specOf(j.kind), settle = springSettle(spec, Math.min(.02, rest / Math.max(1, reach))), started = now(), pace = frame();
    j.going = true; cancel(j.timer); j.timer = null;
    const wait = () => { const instant = started + (Math.floor((now() - started) / pace + .25) + 1) * pace; j.step = typeof clock.at === 'function' ? clock.at(step, instant) : later(step, Math.max(1, instant - now())); every(); };
    const step = () => {
      if (job !== j) return; const t = (now() - started) / 1000;
      if (t >= settle || !alive()) { finish('done'); return; }
      draw(springAt(spec, t)); wait();
    };
    draw(0); wait(); return Math.round(settle * 1000);
  }
  /** A press or a wheel on the page being left while it is still to be seen: the movement ends and the arriving page has it, its release too. */
  function catchPresses(j, entry) {
    letGo(); if (!live(entry) || typeof entry.view.webContents.on !== 'function') return; const wc = entry.view.webContents; let pressed = null;
    const heard = (event, mouse) => {
      const press = mouse.type === 'mouseDown' || mouse.type === 'mouseWheel';
      if (press && job === j) {
        event.preventDefault?.(); const target = pages.get(j.to), from = entry.view.getBounds(), dx = from.x - j.area.x, dy = from.y - j.area.y; finish('press', true);
        if (mouse.type === 'mouseDown' && live(target)) { pressed = { target, dx, dy }; focus(target.view.webContents); }
        send(target, { ...mouse, x: mouse.x + dx, y: mouse.y + dy }); if (!pressed) { letGo(); return; }
        later(() => { if (pressed) release({ ...mouse, type: 'mouseUp' }); }, PRESS_MS);       // a release that never came (its page is hidden by now): no button stays down
      } else if (mouse.type === 'mouseUp' && pressed) { event.preventDefault?.(); release(mouse); }
    };
    const release = mouse => { const { target, dx, dy } = pressed; pressed = null; letGo(); send(target, { ...mouse, x: mouse.x + dx, y: mouse.y + dy }); };
    wc.on('before-mouse-event', heard); const mine = catching = () => { if (catching === mine) catching = null; try { wc.removeListener('before-mouse-event', heard); } catch { /* the page closed */ } };
  }
  const letGo = () => catching?.();
  function send(entry, mouse) { if (live(entry)) try { entry.view.webContents.sendInputEvent({ ...mouse }); } catch { /* the page closed */ } }

  // --- the live pages move ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
  /** The arriving page is there: starts the slide in this very turn, so that no frame shows it at rest first. False: a clean cut. */
  function begin(j) {
    const win = getWindow(), parent = win.contentView, next = j.toWeb ? pages.get(j.to) : null, old = j.fromWeb ? pages.get(j.from) : null, ui = parent.children.indexOf(interfaceView());
    const usable = entry => live(entry) && entry.view.getVisible() && !entry.boundsTimer && !Object.prototype.hasOwnProperty.call(entry.view, 'setBounds') && parent.children.indexOf(entry.view) > ui;
    if (j.toWeb && !usable(next) || j.fromWeb && !usable(old)) return false;
    const base = (old || next).view.getBounds(); if (next && !same(next.view.getBounds(), base) || base.width < 240 || base.height < 200) return false;
    const [width, height] = win.getContentSize(), way = slideWay(j, base, { left: base.x, top: base.y, right: width - base.x - base.width, bottom: height - base.y - base.height }, { newMoves: !!next, oldMoves: !!old });
    if (!way) return false;
    const mover = way.move === 'new' ? next : old, second = way.beside ? way.move === 'new' ? old : next : null;
    if (next && old) stack(next.view, old.view, way.move === 'old');
    Object.assign(j, { area: base, way, mover, second, next });
    // the page being left gets darker under the arriving one, from nothing; one that slides off over the arriving page stays as it is
    const shade = way.move === 'new' && old ? shadeOf(j, base) : null; if (shade) { put(j.veil = own(new View()), old.view); j.veil.setBorderRadius(j.radius); put(j.shade = shade.view, j.veil); }
    const move = (entry, { from, to }, k) => { const box = { ...base, [way.axis]: base[way.axis] + Math.round(mix(from, to, k)) }; entry.view.setBounds(box); return box; };
    const ms = run(j, Math.abs(way.to - way.from), 1, k => {
      const one = move(mover, way, k), two = second && live(second) ? move(second, way.beside, k) : base; if (!shade) return;
      j.veil.setBackgroundColor(black(VEIL * Math.min(1, k * 1.6))); j.veil.setBounds(two); shade.place(one, two); for (const view of [j.veil, j.shade]) if (!view.getVisible()) view.setVisible(true);
    }, () => live(mover), () => {
      for (const entry of [mover, second]) if (entry) entry.boundsTimer = { travel: j, cancel: () => { if (job === j) { if (entry === next) j.placed = true; finish('placed'); } } };   // another placement of this page ends the movement and is made (page-motion.cjs cancelStep)
    });
    if (old) catchPresses(j, old);
    say('go', `${j.kind} ${way.move} ${way.axis} ${way.from}>${way.to} ${ms} ms`);
    return true;
  }
  /** The soft edge along the side the arriving page comes from: it lies on the page being left, just before that page's edge and a little under its round corners. */
  function shadeOf(j, base) {
    const { axis, sign } = j, thick = SHADE + j.radius, long = axis === 'y' ? base.width : base.height, w = axis === 'y' ? long : thick, h = axis === 'y' ? thick : long, pixels = Buffer.alloc(w * h * 4), view = own(new ImageView());
    const dark = at => { const p = Math.max(0, Math.min(1, ((sign > 0 ? at : thick - 1 - at) + 1) / SHADE)); return Math.round(255 * SHADE_DARK * p * p); };
    for (let y = 0, i = 3; y < h; y++) for (let x = 0; x < w; x++, i += 4) pixels[i] = dark(axis === 'y' ? y : x);
    view.setImage(nativeImage.createFromBitmap(pixels, { width: w, height: h, scaleFactor: 1 }));
    const size = axis === 'y' ? base.height : base.width, on = { x: w, y: h };
    return { view, place: one => { const lead = sign > 0 ? one[axis] - SHADE : one[axis] + size - j.radius; view.setBounds({ ...base, [axis]: lead, width: on.x, height: on.y }); } };
  }
  function stopMoving(j) {
    if (j.step) cancel(j.step);
    if (!j.mover) return;
    for (const entry of [j.mover, j.second]) if (entry?.boundsTimer?.travel === j) entry.boundsTimer = null;
    if (j.next && !j.placed && live(j.next) && !same(j.next.view.getBounds(), j.area)) j.next.view.setBounds(j.area);
  }

  // --- a picture grows or gets smaller -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
  /** The tab `id` is being closed. The page may go when this is null, or once the promise is settled: its picture lies over it then, or there is none (COVER_MS at the most; the next page never waits for it, see above). */
  function closing(id) {
    if (ahead?.id === id) ahead = null; const j = job;
    if (j?.early && j.from === id && !j.loaded && j.spare?.image) { pictured(j, j.spare.image); if (job !== j) return null; }        // an empty one: a clean cut
    if (!j?.early || j.from !== id) { if (j && (j.from === id || j.to === id)) finish('a tab closes'); return null; }
    j.early = false; cancel(j.timer); j.timer = later(() => { if (job === j && !j.going) finish('late'); }, CLOSE_LATE_MS); say('plan', `close, ${j.loaded ? 'ready' : 'on its way'}`);
    if (j.loaded) { if (j.web) lay(j); return null; }
    return new Promise(resolve => { j.settled = resolve; later(() => { if (job === j && !j.loaded) finish('late'); }, COVER_MS); });
  }
  /** The close button of the tab on screen is pressed: the click comes some 100 ms later, so the picture is there by then. Let go elsewhere, it goes again. False: this close is a clean cut. */
  function soon(id, state, { row = null, quick = false } = {}) {
    if (job?.early && job.from === id) { rowAt(job, row); return true; }                    // with Cmd/Ctrl+W the interface says where the row stands a moment later
    if (job) return false; const j = startClose(id, state); if (!j) return false; rowAt(j, row);
    j.early = true; j.quick = quick; cancel(j.timer); j.timer = later(() => { if (job === j && j.early) finish('let go'); }, SOON_MS); return true;
  }
  /** Cmd/Ctrl+W: `tell` asks the interface to close the tab as its own button does, drawn ahead; `close` is the plain way, taken when nothing will move, or when the interface does not answer. */
  function key(id, state, tell, close) {
    if (state.tabs.find(tab => tab.id === id)?.contentKind !== 'web' || !soon(id, state, { quick: true })) { close(); return; }
    const mine = ahead = { id }; tell(); if (job?.early && !job.taking && job.spare?.image && !job.loaded) pictured(job, job.spare.image); later(() => { if (ahead === mine) { ahead = null; close(); } }, AHEAD_MS);
  }
  /** `row`: where the tab's row stands in the window, as the interface says it. */
  const rowAt = (j, row) => { if (row) j.row = { ...row, x: row.x - j.area.x, y: row.y - j.area.y }; };
  /** Every key of the window, before it is acted on. */
  function typed({ type, key: name, isAutoRepeat, shift, alt }, state) {
    if (name === modifier && type === 'keyDown' && !shift && !alt) {
      if (isAutoRepeat || job || now() - spareAt < SPARE_MS) return; const id = state.activeTabId, can = closable(id, state); if (!can?.entry) return;
      const mine = spare = { id, area: can.box.bounds, at: now(), image: null }; spareAt = now(); later(() => drop(mine), SPARE_MS);
      try { Promise.resolve(can.entry.view.webContents.capturePage()).then(image => { if (mine.gone) return; mine.image = image; if (job?.spare === mine && !job.early && !job.loaded) pictured(job, image); }).catch(() => {}); } catch { drop(mine); }
    } else if (spare && (type === 'keyDown' || name === modifier)) { const mine = spare; later(() => drop(mine), 0); }       // after this key: if it closes the tab, that has it by then (startClose)
  }
  const drop = mine => { if (!mine || mine.taken) return; mine.gone = true; mine.image = null; if (spare === mine) spare = null; };
  /** Can the closing of this tab move at all? */
  function closable(id, state) {
    const tab = state.tabs.find(item => item.id === id);
    if (!tab || state.activeTabId !== id || state.windowUi?.split || tab.privacy && tab.privacy !== 'private' || state.tabs.length < 2 || !wanted() || now() - lastAt < BURST_MS) return null;
    const box = area(id), at = place(state); if (!box || box.bounds.width < 240 || box.bounds.height < 200) return null;
    const web = tab.contentKind === 'web', entry = web ? pages.get(id) : null; return web && !(live(entry) && entry.view.getVisible()) ? null : { box, at, web, entry };
  }
  function startClose(id, state) {
    const can = closable(id, state); if (!can) return null; const { box, at, web, entry } = can;
    const j = job = { kind: 'close', from: id, to: null, id: ++seq, at: now(), area: box.bounds, radius: box.radius, web, leaving: null, asked: false, loaded: false, going: false, timer: null, ...listSide(at.vertical, at.side) };
    if (spare?.id === id && same(spare.area, j.area)) { j.spare = spare; spare.taken = true; spare = null; }
    if (web) hearAnswer(j, entry.view.webContents); if (!j.spare?.image || now() - j.spare.at > SPARE_FRESH_MS) take(j, entry);
    return j;
  }
  /** The page may go (it is gone), or asks first and stays: its picture starts to get smaller only then, or after ANSWER_MS when it takes its time. */
  function hearAnswer(j, wc) {
    const gone = () => { j.free = true; j.unhear(); if (job === j && j.asked) go(j); }, stays = () => { j.stays = true; };
    if (typeof wc.on !== 'function') { j.free = true; return; }
    wc.on('destroyed', gone); wc.on('will-prevent-unload', stays); j.unhear = () => { j.unhear = null; try { wc.removeListener('destroyed', gone); wc.removeListener('will-prevent-unload', stays); } catch { /* the page closed */ } };
  }
  /** Its last frame is there and has the right size: a picture of it can be taken while it is still hidden. */
  const settled = (entry, j) => { if (!entry.everShown || entry.framesReleased) return false; const b = entry.view.getBounds(); return b.width === j.area.width && b.height === j.area.height; };
  /** A picture as it is drawn. Chromium keeps every image it was ever given for half a minute in the graphics process, so a frame gets no more pixels than it shows: five quick closes held 700 MB when each frame had the whole
   * picture (measured 29 Dec 2026). `soft`: a copy at one pixel for each pixel of the window, from which each frame's own size is made (5 ms for the copy, 1 to 2 for a frame). `pixels`: its own ones, for a chosen picture's
   * last steps and a closing one still at rest; a captured picture is in the display's own colours, and turning a whole page of it into plain pixels takes long (39 ms on a Retina display): sharpen does it in strips. */
  function shotOf(image, small = false) {
    if (!image || image.isEmpty()) return null; const [rep] = image.getScaleFactors(), { width, height } = image.getSize(rep || 1);
    return { image, width, height, rep: rep || 1, soft: null, pixels: small ? image.toBitmap({ scaleFactor: rep || 1 }) : null };
  }
  /** The picture `width` x `height` large in the window's pixels: covering that box from its top left corner, cut off at `width` and `height`. `whole`: with its own pixels, as soon as they are there. */
  function imageOf(shot, width, height, whole) {
    const own = shot.pixels && (whole || !shot.soft), { width: w, height: h } = own ? shot : shot.soft.getSize(), k = Math.max(width / w, height / h); let image, size;
    if (own) { const rows = Math.min(h, Math.ceil(height / k)); image = nativeImage.createFromBitmap(rows === h ? shot.pixels : shot.pixels.subarray(0, rows * w * 4), { width: w, height: rows, scaleFactor: 1 / k }); size = { width: w * k, height: rows * k }; }
    else { size = { width: Math.max(width, Math.round(w * k)), height: Math.max(height, Math.round(h * k)) }; image = size.width === w && size.height === h ? shot.soft : shot.soft.resize({ ...size, quality: 'good' }); }
    return size.width > width + 1 || size.height > height + 1 ? image.crop({ x: 0, y: 0, width, height }) : image;
  }
  const softOf = (j, got) => got.width > j.area.width ? got.image.resize({ width: j.area.width, height: j.area.height, quality: 'good' }) : got.image;
  /** Its own pixels, a strip at a time, so that no step of a movement comes late. */
  function sharpen(j, shot) {
    const { image, width, height, rep } = shot; if (rep !== 1) { shot.pixels = image.toBitmap({ scaleFactor: rep }); return; }
    const rows = Math.max(1, Math.ceil(STRIP / width)), pixels = Buffer.allocUnsafe(width * height * 4); let y = 0;
    const strip = () => { if (job !== j) return; const high = Math.min(rows, height - y); image.crop({ x: 0, y, width, height: high }).toBitmap().copy(pixels, y * width * 4); y += high; if (y < height) later(strip, STRIP_PAUSE_MS); else shot.pixels = pixels; };
    strip();
  }
  /** The page's picture. One the interface draws is see-through on the window's glass: it lies on the surface colour. */
  function take(j, entry) {
    if (j.taking) return; j.taking = true;
    const covered = entry && !entry.view.getVisible(), wc = entry ? entry.view.webContents : interfaceContents();
    if (!wc || wc.isDestroyed()) { finish('no page'); return; }
    let shot; try { shot = entry ? wc.capturePage(undefined, covered ? { stayHidden: true, stayAwake: false } : undefined) : wc.capturePage(j.area); } catch { if (!j.loaded) finish('no picture'); return; }
    Promise.resolve(shot).then(image => {
      if (job !== j || j.kind === 'close' && j.loaded) return; if (j.kind === 'close') { pictured(j, image); return; }
      const got = shotOf(image); if (!got || !fits(j, got)) { if (!j.loaded) finish('no picture'); return; }     // a chosen picture goes on as the small one it is
      got.soft = softOf(j, got); j.shot = got; sharpen(j, got);
    }).catch(() => { if (job === j && !j.loaded) finish('no picture'); });
  }
  const fits = (j, got) => Math.abs(got.width / got.height - j.area.width / j.area.height) <= .02;
  /** The closing page's picture is there. */
  function pictured(j, image) {
    const got = shotOf(image); if (!got || !fits(j, got)) { finish('no picture'); return; }
    got.soft = softOf(j, got); j.shot = got; j.loaded = true; if (!j.quick) sharpen(j, got);     // a press leaves time for its own pixels, a key does not
    if (!j.early) { if (j.web) lay(j); j.settled?.(); }                          // over the page itself, which can go under it now
  }
  /** The picture view over every page, under the popups; a chosen picture lies over the panel too, which closes under it. */
  function lay(j) {
    if (!j.picture) { j.picture = own(new ImageView()); if (!j.web) j.picture.setBackgroundColor(surface()); }
    put(j.picture, j.kind === 'pick' ? parentView().children.filter(view => view !== j.picture).at(-1) : topPage());
    drawPicture(j, { x: 0, y: 0, width: j.area.width, height: j.area.height }, j.radius);
  }
  /** A popup was put on top (mac-material.cjs does so while it closes too): a chosen picture stays over its panel. */
  function raised() { if (job?.kind === 'pick' && job.picture) put(job.picture, parentView().children.filter(view => view !== job.picture).at(-1)); }
  /** The picture in `box` (in the page area's pixels), covering it from its top edge; what is outside the page area is cut off, so that it goes under the edge of the tab list. */
  function drawPicture(j, box, radius) {
    const b = { x: Math.round(box.x), y: Math.round(box.y), width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) }, { area: a, picture: view } = j;
    const left = Math.max(0, b.x), top = Math.max(0, b.y), width = Math.min(a.width, b.x + b.width) - left, height = Math.min(a.height, b.y + b.height) - top;
    if (width < 2 || height < 2) { view.setVisible(false); return; }
    // near its place it hardly changes any more: a new image only for every second pixel (it stands in the middle of its view, so it is off by one at most), and with its own pixels
    const whole = b.width >= a.width - NEAR, cut = width !== b.width || height !== b.height, had = j.drawn, near = whole ? 2 : 0;
    if (!had || had.shot !== j.shot || had.own !== (whole && !!j.shot.pixels) || cut || had.cut || Math.abs(had.width - width) > near || Math.abs(had.height - height) > near) {
      let image = imageOf(j.shot, b.width, b.height, whole); if (cut) image = image.crop({ x: left - b.x, y: top - b.y, width, height });
      view.setImage(image); j.drawn = { shot: j.shot, own: whole && !!j.shot.pixels, cut, width, height };
    }
    view.setBounds({ x: a.x + left, y: a.y + top, width, height }); view.setBorderRadius(Math.round(radius)); if (!view.getVisible()) view.setVisible(true);
  }
  /** Both halves are there (the picture, the pages' change): the movement starts. */
  function go(j) {
    if (job !== j || j.going || !j.loaded || !j.asked) return;
    if (j.kind === 'close' && j.web && !j.free) { j.answer ??= later(() => { if (job === j && !j.stays) { j.free = true; go(j); } }, ANSWER_MS); return; }
    if (j.kind === 'close' && j.leaving) { const entry = j.leaving; j.leaving = null; if (live(entry)) { entry.view.setVisible(false); try { hidden(j.from); } catch { /* closing */ } } }     // its picture covers it: what gets smaller uncovers the next page, not this one
    const closes = j.kind === 'close', { from, to } = boxes(j, j.area), full = Math.max(j.radius, ROUND);
    if (!j.picture) lay(j);
    // the page that is uncovered gets lighter, the one that is covered darker
    const under = closes ? (live(pages.get(j.to)) && pages.get(j.to).view) || interfaceView() : live(pages.get(j.from)) ? pages.get(j.from).view : null;
    if (under) { put(j.veil = own(new View()), under); j.veil.setBorderRadius(j.radius); j.veil.setBounds(j.area); }
    const ms = run(j, reachOf({ from, to }), 1.5, k => {
      drawPicture(j, { x: mix(from.x, to.x, k), y: mix(from.y, to.y, k), width: mix(from.width, to.width, k), height: mix(from.height, to.height, k) }, closes ? mix(j.radius, full, Math.min(1, k * 4)) : mix(full, j.radius, Math.max(0, k * 4 - 3)));
      if (j.veil) { j.veil.setBackgroundColor(black(closes ? VEIL * (1 - k) : VEIL * Math.min(1, k * 1.6))); if (!j.veil.getVisible()) j.veil.setVisible(true); }
    }, () => true);
    if (!closes) catchPresses(j, pages.get(j.from));
    say('go', `${j.kind} ${Math.round(now() - j.at)} ms, ${ms} ms long`);
  }
  function ask(j) {
    if (j.asked) return; if (j.kind === 'close' && !j.loaded) { finish('late'); return; }
    j.asked = true; if (j.kind === 'pick') { take(j, pages.get(j.to)); cancel(j.timer); j.timer = later(() => { if (job === j && !j.going) finish('late'); }, HOLD_MS); }
    go(j);
  }

  /** A page is shown or hidden now: the last step of every change of the pages (after page-still.cjs, page-frames.cjs and the interface's own hold, so the arriving page has drawn when the one being left is hidden). */
  function present(entry, shown, id) {
    const j = job, pass = () => entry.view.setVisible(shown);
    if (!j) { pass(); return; }
    // the interface draws a click on the close button ahead of main: the next page is shown while the closing one still lives
    if (shown && j.kind === 'close' && !j.early && !j.to && id !== j.from) Object.assign(j, { to: id, toWeb: true });
    if (shown && id === j.to) {
      if (j.slides) { const cold = !!entry.framesReleased; pass(); if (!j.fromWeb && !(!cold && begin(j))) finish('cut'); return; }
      const other = pages.get(j.from); if (live(other) && other.view.getVisible()) stack(entry.view, other.view, true); pass();
      if (!same(entry.view.getBounds(), j.area)) { finish('another place'); return; }
      // a tab that closes uncovers the page under it: that one has to be drawn. Only a Mac knows which pages have lost their frame (page-frames.cjs); elsewhere each one is asked, and for DRAWN_MS at the most
      if (j.kind === 'close') {
        if (!j.loaded || !(redraws || entry.framesReleased && entry.everShown)) { ask(j); return; }
        const start = () => { if (job === j) ask(j); }; try { Promise.resolve(entry.view.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 })).then(start, start); if (redraws) later(start, DRAWN_MS); } catch { start(); }
      }
      return;
    }
    if (!shown && id === j.from) {
      if (j.kind === 'close' && j.going) { pass(); return; }               // its picture is on its way already
      if (j.leaving) return;                                               // it is moving, or lies under the picture: hidden when that is over
      j.leaving = entry; if (!j.slides) { ask(j); return; }
      if (!begin(j)) finish('cut');
      return;
    }
    if (shown && id === j.from && j.leaving) { j.leaving = null; finish('back'); pass(); return; }
    finish(shown ? 'another page' : 'the page went'); pass();
  }
  /** The interface's layout is in force: a tab closes over a page the interface draws, or over one whose view was there already. */
  function laidOut(shownIds) { const j = job; if (j && !j.asked && j.kind === 'close' && j.to && (j.toWeb ? shownIds.includes(j.to) : !shownIds.length)) ask(j); }
  function finish(why, keepPress = false) {
    const j = job; if (!j) return; job = null; cancel(j.timer); cancel(j.answer); j.unhear?.(); j.spare = null; j.settled?.(); if (!keepPress) letGo();
    stopMoving(j);
    if (j.leaving && live(j.leaving)) { j.leaving.view.setVisible(false); try { hidden(j.from); } catch { /* closing */ } }
    const left = j.way && j.fromWeb ? pages.get(j.from) : null; if (live(left) && !same(left.view.getBounds(), j.area)) left.view.setBounds(j.area);     // hidden now, back at its own place for the next time (or shown again, asked back mid-way)
    const parent = parentView(); for (const view of [j.picture, j.shade, j.veil]) if (view) try { view.setVisible(false); parent?.removeChildView(view); } catch { /* the window is closing */ }
    j.shot = j.drawn = j.picture = j.shade = j.veil = null;
    say('end', `${why} ${Math.round(now() - j.at)} ms`);
  }
  /** Privacy: the one picture there can be is dropped now, and nothing of a chosen one is remembered. */
  function forgetPictures() { pick = null; drop(spare); if (job && !job.slides) finish('forget'); }
  function dispose() { disposed = true; drop(spare); finish('dispose'); letGo(); }
  return { onState, closing, soon, key, typed, raised, picked, present, laidOut, finish, forgetPictures, dispose, get moving() { return !!job; } };
}
module.exports = { createTabTravel, SOON_MS, AHEAD_MS, COVER_MS, SPARE_MS, SPARE_FRESH_MS, ANSWER_MS };
