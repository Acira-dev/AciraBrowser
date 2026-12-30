'use strict';
// The screenshot editor's page: what it shows and what it does (15.1; opened by desktop/shot-editor.cjs, the sums are in shot-editor-core.js).
//  - `doc` is the whole edit: {crop, out, marks}, in the picture's own pixels and never changed in place, so Undo and Redo only step through a list
//  - a camera says how the picture lies on the page; every move (opening, closing, a crop taking hold) is one way between two cameras
//  - the picture itself is only touched at the end: Done and Save draw the marks on it at full size (a very large one in bands of rows)
//  - a very large page is never held whole: a small view of all of it lies underneath, and the bands that are on screen lie over it with every pixel they have
//  - whatever way it is closed (Done, the x, Escape, a press beside it, Cmd W, the tab going), what was drawn is copied and the notice says so
(() => {
 const C = globalThis.ShotCore, api = window.shotEditor, $ = id => document.getElementById(id), root = document.documentElement;
 const pic = $('pic'), base = $('base'), marksBox = $('marks'), wordsBox = $('words'), plateBox = $('plate'), still = $('still'), scrim = $('scrim'), top = $('top'), foot = $('foot'), choices = $('choices'), note = $('note'), cutroom = $('cutroom'), cutBox = $('cut'), cross = $('cross'), lens = $('lens'), type = $('type'), tip = $('tip'), slide = $('slide'), slideX = $('slidex'), edge = $('edge'), sharp = $('sharp'), zoomKey = $('zoom'), pickerBox = $('picker');
 const FOOT = 48, PAD = 16, OUTER = 20, CORNER = 8, SCREEN = devicePixelRatio || 1;
 const COLORS = [['red', '#E5484D'], ['orange', '#F76B15'], ['yellow', '#FFC53D'], ['green', '#30A46C'], ['blue', '#3B82F6'], ['black', '#111113'], ['white', '#FFFFFF']];
 const WIDE = { pen: [2.5, 4, 7], arrow: [2.5, 4, 6.5], box: [2.5, 4, 6.5], marker: [12, 18, 28], text: [15, 21, 32] };   // points on screen as it is drawn
 const KEYS = { crop: 'C', resize: 'R', pen: 'P', marker: 'H', arrow: 'A', box: 'B', text: 'T', blur: 'X', pick: 'I', words: 'L' }, TOOLS = [['crop', 'resize'], ['pen', 'marker', 'arrow', 'box', 'text', 'blur'], ['pick', 'words']];
 const stroke = d => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`, solid = d => `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">${d}</svg>`;
 const ICONS = {
  crop: stroke('<path d="M4.5 1.5v8.5a1.5 1.5 0 0 0 1.5 1.5h8.5M1.5 4.5h8.5a1.5 1.5 0 0 1 1.5 1.5v8.5"/>'),
  resize: stroke('<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>'),
  pen: solid('<path d="M14.24 1.76Q13.493 1.013 12.4 1.013Q11.307 1.013 10.507 1.76L2.667 9.653Q2.08 10.187 1.867 10.987L1.013 14.4Q0.96 14.667 1.147 14.853Q1.333 15.04 1.6 14.987L5.013 14.133Q5.813 13.92 6.347 13.333L14.24 5.493Q14.987 4.693 14.987 3.6Q14.987 2.507 14.24 1.76ZM11.253 2.453Q11.733 1.973 12.4 1.973Q13.067 1.973 13.547 2.453Q14.027 2.933 14.027 3.6Q14.027 4.267 13.547 4.747L12.747 5.547L10.453 3.253ZM9.76 3.947 12.053 6.24 5.653 12.64Q5.28 13.013 4.747 13.12L2.187 13.813L2.827 11.253Q2.987 10.72 3.36 10.347Z"/>'),
  marker: stroke('<path d="m9.6 2.4 4 4-5.1 5.1H5.8L4.5 10.2V7.5zM4.5 10.2l-2 3.3h3.6l1.2-2M10 13.5h4M7 5l4 4"/>'),
  arrow: stroke('<path d="M3 13 13 3M6.5 3H13v6.5"/>'),
  box: stroke('<rect x="2.5" y="3.5" width="11" height="9" rx="1.6"/>'),
  text: stroke('<path d="M3.5 5V3.5h9V5M8 3.5v9M6.3 12.5h3.4"/>'),
  blur: solid('<circle cx="8" cy="8" r="1.5"/><circle cx="8" cy="3.8" r="1.05"/><circle cx="8" cy="12.2" r="1.05"/><circle cx="3.8" cy="8" r="1.05"/><circle cx="12.2" cy="8" r="1.05"/><circle cx="4.2" cy="4.2" r=".75"/><circle cx="11.8" cy="4.2" r=".75"/><circle cx="4.2" cy="11.8" r=".75"/><circle cx="11.8" cy="11.8" r=".75"/>'),
  pick: stroke('<path d="M8.6 5.2 3.4 10.4c-.3.3-.5.7-.6 1.1l-.4 1.7c-.1.3.1.5.4.4l1.7-.4c.4-.1.8-.3 1.1-.6l5.2-5.2M7.6 4.2l4.2 4.2M9.6 6.2l2.9-2.9"/>'),
  words: stroke('<path d="M2.5 5V3.6a1.1 1.1 0 0 1 1.1-1.1H5M11 2.5h1.4a1.1 1.1 0 0 1 1.1 1.1V5M13.5 11v1.4a1.1 1.1 0 0 1-1.1 1.1H11M5 13.5H3.6a1.1 1.1 0 0 1-1.1-1.1V11M5.5 6.4v-.9h5v.9M8 5.5v5M7.1 10.5h1.8"/>'),
  undo: stroke('<path d="M5.5 3.5 2.5 6.5l3 3M2.75 6.5h6.75a3.75 3.75 0 0 1 0 7.5H7.5"/>'),
  redo: stroke('<path d="m10.5 3.5 3 3-3 3M13.25 6.5H6.5a3.75 3.75 0 0 0 0 7.5h2"/>'),
  close: stroke('<path d="m4 4 8 8M12 4l-8 8"/>'),
  link: stroke('<path d="M6.5 4.5h-1a3 3 0 0 0 0 6h1M9.5 4.5h1a3 3 0 0 1 0 6h-1M5.5 7.5h5"/>'),
 };
 let cfg = null, W = 1, H = 1, dense = 1, large = false, vs = 1, ctx = null, source = null;
 let doc = { crop: null, out: null, marks: [] }, clean = doc, told = false; const first = doc; let past = [], future = [];
 let tool = '', asking = false, busy = false, phase = 'opening', live = null, cut = null, ratio = 'free', hold = null, typing = null, pointer = null, found = null, ownColor = '', lastPick = '';
 const ink = { pen: '#E5484D', marker: '#FFC53D' }; let weight = 1;
 let plate = null, room = null, cam = null, scroll = 0, most = 0, scrollX = 0, mostX = 0, zoom = 1, range = { least: 1, most: 1 }, sheets = null, moving = null, glideNow = null, noteTimer = 0, onLanded = () => {}, seen = null, loaded = null;

 const word = (id, values) => { let text = cfg?.words[id] || id; for (const [key, value] of Object.entries(values || {})) text = text.replace(`{${key}}`, value); return text; };
 const full = () => ({ x: 0, y: 0, width: W, height: H }), part = () => (tool === 'crop' ? full() : doc.crop || full());
 const outOf = (d = doc) => d.out || { width: (d.crop || full()).width, height: (d.crop || full()).height };
 const changed = () => doc !== clean, inks = () => tool === 'marker' ? 'marker' : 'pen', color = () => ink[inks()];
 let percent = new Intl.NumberFormat('en', { style: 'percent' });
 const quick = () => C.moveMs(cfg.speed), snap = n => Math.round(n * SCREEN) / SCREEN;
 const make = (tag, props = {}, ...children) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(props)) if (key === 'html') node.innerHTML = value; else if (key.startsWith('on')) node.addEventListener(key.slice(2), value); else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value); node.append(...children); return node; };

 // ---- where everything lies ----
 let TOP = 52;
 /** The keys fit the page's width: as they are, closer together, or (a page beside the chat, long words) Undo, Save and Done in a row of their own over the tools. */
 function fitKeys(wide) {
  const list = document.body.classList, need = () => 2 * 10 + $('tools').offsetWidth + $('acts').offsetWidth + 24; list.remove('tight', 'rows'); list.toggle('tiny', wide < 360); TOP = 52;
  let keys = need(); if (keys > wide) { list.add('tight'); keys = need(); if (keys > wide) { list.add('rows'); TOP = 88; keys = 0; } } return keys;
 }
 /** The size at the right leaves when the chosen tool needs the room; something said there still shows. */
 function fitFoot() {
  const list = foot.classList; list.remove('full'); list.add('measure'); const need = choices.offsetWidth + note.offsetWidth + (zoomKey.hidden ? 0 : zoomKey.offsetWidth + 8) + 2 * 16 + 3 * 8; list.remove('measure'); list.toggle('full', need > foot.offsetWidth); list.toggle('says', !!noteTimer);
 }
 function place(again) {
  const VW = innerWidth, VH = innerHeight, m = Math.max(8, Math.min(OUTER, VW * .025)), wide = VW - 2 * m, high = VH - 2 * m;
  const keys = fitKeys(wide), view = C.fit({ width: W, height: H }, { width: wide - 2 * PAD, height: high - TOP - FOOT }, dense), shown = Math.min(H * view.scale, high - TOP - FOOT);
  const w = Math.round(C.clamp(W * view.scale + 2 * PAD, Math.min(Math.max(keys, 640), wide), wide)), h = Math.round(C.clamp(shown + TOP + FOOT, Math.min(420, high), high));
  plate = { x: Math.round((VW - w) / 2), y: Math.round((VH - h) / 2), width: w, height: h };
  room = { x: plate.x + PAD, y: plate.y + TOP, width: w - 2 * PAD, height: h - TOP - FOOT };
  for (const [node, y, height] of [[plateBox, plate.y, h], [top, plate.y, TOP], [foot, plate.y + h - FOOT, FOOT]]) Object.assign(node.style, { left: plate.x + 'px', top: y + 'px', width: w + 'px', height: height + 'px' });
  foot.style.transformOrigin = `0 ${FOOT - h}px`;
  Object.assign(still.style, { left: -plate.x + 'px', top: -plate.y + 'px', width: VW + 'px', height: VH + 'px' });
  fitFoot(); if (again) { settle(rest()); drawCut(); }
 }
 /** Where the picture rests now: whole in its room, never larger than it was on the page; a page much taller than the room keeps a width that can be read and is scrolled. `zoom` is on top of that (1: as it opens). */
 function rest() {
  const c = part(), out = tool === 'crop' ? c : outOf(), { scale } = C.fit(out, room, dense), k = scale * Math.min(1, Math.max(1, 200 / (Math.max(out.width, out.height) * scale)));
  range = C.zoomRange(out.width * k / c.width, out.height * k, room.height, SCREEN); zoom = C.clamp(zoom, range.least, range.most);
  const w = snap(out.width * k * zoom), h = out.height * k * zoom, wide = Math.min(w, room.width), seen = Math.min(h, room.height);
  most = Math.max(0, h - seen); scroll = C.clamp(scroll, 0, most); mostX = Math.max(0, w - wide); scrollX = C.clamp(scrollX, 0, mostX);
  const rect = { x: snap(room.x + (room.width - wide) / 2), y: snap(room.y + (room.height - seen) / 2), width: wide, height: snap(seen) }, kx = w / c.width, ky = h / c.height;
  return { rect, x: rect.x - c.x * kx - scrollX, y: rect.y - c.y * ky - scroll, kx, ky, r: CORNER };
 }
 const put = camera => Object.assign(pic.style, C.cameraStyle(camera, { width: W, height: H }, dense));
 function settle(camera) { cam = camera; put(cam); bar(); void sharpen(); }
 function bar() {
  document.body.classList.toggle('open', phase === 'open' && !glideNow); Object.assign(edge.style, { left: cam.rect.x + 'px', top: cam.rect.y + 'px', width: cam.rect.width + 'px', height: cam.rect.height + 'px' });
  const open = phase === 'open', { rect } = cam; document.body.classList.toggle('tall', most > 1 && open); document.body.classList.toggle('broad', mostX > 1 && open);
  if (most > 1) { const h = Math.max(28, rect.height * rect.height / (rect.height + most)); Object.assign(slide.style, { left: Math.min(rect.x + rect.width + 5, plate.x + plate.width - 9) + 'px', top: rect.y + (rect.height - h) * scroll / most + 'px', height: h + 'px' }); }
  if (mostX > 1) { const w = Math.max(28, rect.width * rect.width / (rect.width + mostX)); Object.assign(slideX.style, { left: rect.x + (rect.width - w) * scrollX / mostX + 'px', top: rect.y + rect.height + 2 + 'px', width: w + 'px' }); }
  zoomKey.hidden = Math.abs(zoom - 1) < .005; if (!zoomKey.hidden) zoomKey.textContent = percent.format(cam.kx * dense); pic.classList.toggle('pixels', cam.kx * SCREEN >= 3);
 }
 /** One clock for a movement: `draw` gets how far it is (0 to 1, the curve in it). All that moves is set in the same frame, so nothing runs ahead; `turn` sends it the other way from where it is. */
 function travel(ms, draw, from = 0) {
  const trip = { p: from, way: 1, pace: 1, on: false, done: null };
  trip.turn = (way, pace = 1) => { trip.way = way; trip.pace = pace; trip.done?.(false); const end = new Promise(resolve => { trip.done = resolve; }); if (!trip.on) { trip.on = true; trip.last = 0; draw(C.ease(trip.p)); requestAnimationFrame(tick); } return end; };
  trip.stop = () => { trip.on = false; trip.done?.(false); trip.done = null; };
  function tick(now) { if (!trip.on) return; if (trip.last) trip.p = C.clamp(trip.p + trip.way * trip.pace * Math.min(50, now - trip.last) / ms, 0, 1); trip.last = now; draw(C.ease(trip.p)); if (trip.p === (trip.way > 0 ? 1 : 0)) { trip.on = false; const { done } = trip; trip.done = null; done?.(true); } else requestAnimationFrame(tick); }
  return trip;
 }
 /** To where the picture rests now, from where it is on screen at this moment. */
 function glide() {
  const from = glideNow ? glideNow.at : cam, to = rest(), ms = Math.round(quick() * .8);
  glideNow?.trip.stop(); glideNow = null; settle(to); drawCut(); if (!ms || JSON.stringify(from) === JSON.stringify(to)) return;
  const mine = glideNow = { at: from, trip: null }; mine.trip = travel(ms, p => { mine.at = C.cameraAt(from, to, p); put(mine.at); }); bar(); cutroom.style.opacity = '0';
  void mine.trip.turn(1).then(whole => { if (!whole || glideNow !== mine) return; glideNow = null; cutroom.style.opacity = ''; put(cam); bar(); });
 }
 function scrollTo(value, sideways = scrollX) {
  const y = C.clamp(value, 0, most), x = C.clamp(sideways, 0, mostX); if (y === scroll && x === scrollX) return;
  if (hold && !hold.pan) { hold.y -= y - scroll; hold.x -= x - scrollX; }   // the edge being dragged goes on with the page
  scroll = y; scrollX = x; settle(rest()); drawCut(); lensAt();
 }
 /** Nearer or farther, around the point of the picture under (x, y); without one, around the middle of what shows. */
 function zoomTo(next, x = cam.rect.x + cam.rect.width / 2, y = cam.rect.y + cam.rect.height / 2, slowly = false) {
  if (phase !== 'open' || busy || live || hold) return; endText(true); next = C.clamp(next, range.least, range.most); if (Math.abs(next - zoom) < 1e-4) return;
  const p = toPicture(x, y, false), from = part(), to = (zoom = next, rest()); scroll = (p.y - from.y) * to.ky - (y - to.rect.y); scrollX = (p.x - from.x) * to.kx - (x - to.rect.x);
  if (slowly) glide(); else { glideNow?.trip.stop(); glideNow = null; cutroom.style.opacity = ''; settle(rest()); drawCut(); } lensAt();
 }
 /** One step in or out, by what it says at the foot (50, 75, 100 %...). */
 const zoomBy = way => { const now = cam.kx * dense, one = now / zoom; zoomTo(C.zoomStep(now, way, { least: range.least * one, most: range.most * one }) / one, undefined, undefined, true); };
 const toPicture = (x, y, inside = true) => { const px = (x - cam.x) / cam.kx, py = (y - cam.y) / cam.ky; return inside ? { x: C.clamp(px, 0, W), y: C.clamp(py, 0, H) } : { x: px, y: py }; };
 const over = (x, y, by = 0) => x >= cam.rect.x - by && y >= cam.rect.y - by && x <= cam.rect.x + cam.rect.width + by && y <= cam.rect.y + cam.rect.height + by;

 // ---- a very large page at full size: the bands that are on screen, each read when it is needed and let go when it is not ----
 function sharpen() {
  if (!sheets) return null; const want = cam.kx * SCREEN <= vs * 1.02 ? [] : C.bandsAt((cam.rect.y - cam.y) / cam.ky, (cam.rect.y + cam.rect.height - cam.y) / cam.ky, sheets.count), waits = [];
  for (const [i, sheet] of sheets.shown) if (!want.includes(i)) { sheets.shown.delete(i); if (sheet.node) { sheet.node.remove(); sheet.node.width = sheet.node.height = 0; } }
  for (const i of want) {
   const from = sheets.all[i]; if (!from || sheets.shown.has(i)) continue; const sheet = { node: null, y: from.y }; sheets.shown.set(i, sheet);
   waits.push(createImageBitmap(from.blob).then(bitmap => {
    if (sheets?.shown.get(i) === sheet) { const [node, c] = canvas(bitmap.width, bitmap.height); c.drawImage(bitmap, 0, 0); Object.assign(node.style, { top: from.y / dense + 'px', width: W / dense + 'px', height: bitmap.height / dense + 'px' }); sheet.node = node; sharp.append(node); } bitmap.close();
   }, () => { sheets?.shown.delete(i); }));
  }
  return waits.length ? Promise.all(waits) : null;
 }
 /** Rows `y` to `y + h` of the picture with the marks on them, every pixel of it. */
 async function rowsOf(y, h) {
  if (!sheets) return copyOf({ x: 0, y, width: W, height: h }, W, h, doc.marks)[0];
  await sheets.done; const [node, c] = canvas(W, h, true); for (const { blob, y: top, height } of sheets.all) if (top < y + h && top + height > y) { const bitmap = await createImageBitmap(blob); c.drawImage(bitmap, 0, top - y); bitmap.close(); }
  c.translate(0, -y); for (const mark of doc.marks) paint(c, mark); return node;
 }

 // ---- the way in and out: one movement, played on or back; turning round midway carries on from there ----
 function fly(way) {
  const ms = quick(), thumb = cfg.thumb; if (!ms || !thumb) return Promise.resolve(true);
  if (!moving) {
   const to = cam, from = C.thumbCamera(thumb, doc.crop || full());
   moving = travel(ms, p => { const g = C.plateAt(from, to, plate, cfg.corner, p); put(C.cameraAt(from, to, p)); Object.assign(plateBox.style, { transform: g.transform, borderRadius: g.borderRadius, opacity: g.opacity }); top.style.transform = foot.style.transform = g.transform; top.style.opacity = foot.style.opacity = g.rows; scrim.style.opacity = p;  }, way > 0 ? 0 : 1);
   document.body.classList.add('moves');
  }
  const mine = moving; return mine.turn(way, way > 0 ? 1 : 1.2).then(whole => { if (whole && moving === mine) { moving = null; if (way > 0) { settle(cam); for (const node of [plateBox, top, foot, scrim]) node.style.transform = node.style.borderRadius = node.style.opacity = ''; document.body.classList.remove('moves'); } } return whole; });
 }
 /** The keeper of the picture hears whether something is drawn that nobody has yet (a tab that is closed asks first, desktop/shot-editor.cjs). */
 const tell = () => { if (told !== changed()) { told = changed(); api.send('changed', told); } };
 async function arrive() { phase = 'opening'; if (!await fly(1) || phase !== 'opening') return; phase = 'open'; bar(); }
 /** Out: `then` is what must have been sent before the page may go. */
 async function leave(then) {
  if (phase === 'leaving') return; phase = 'leaving'; bar(); hideTip(); shut?.(); setAsking(false); lens.hidden = cross.hidden = true;
  const flown = fly(-1), landed = new Promise(resolve => { onLanded = resolve; setTimeout(() => resolve({}), 20000); });
  try { await then; if ((await landed).failed) throw new Error('refused'); } catch { say(word('shots.failed')); await arrive(); return false; }
  if (!await flown) return false; if (quick()) await new Promise(resolve => setTimeout(resolve, 90));   // the small picture waits in its place until the notice is drawn around it
  if (phase !== 'leaving') return false; document.body.classList.remove('on'); api.send('closed'); return true;
 }

 // ---- the edit ----
 function commit(next) { past.push(doc); if (past.length > 200) past.shift(); future = []; doc = next; draw(); }
 function step(back) { if (busy || typing) return; if (tool === 'crop') setTool(''); const from = back ? past : future, to = back ? future : past; if (!from.length) return; to.push(doc); doc = from.pop(); draw(); glide(); if (tool === 'resize') options(); }
 const nodes = new WeakMap();
 function boundsOf(mark) {
  if (mark.box) return mark.kind === 'blur' ? mark.box : grow(mark.box, mark.width);
  const points = mark.points || [mark.from, mark.to]; let x = Infinity, y = Infinity, r = -Infinity, b = -Infinity; for (const p of points) { x = Math.min(x, p.x); y = Math.min(y, p.y); r = Math.max(r, p.x); b = Math.max(b, p.y); }
  return grow({ x, y, width: r - x, height: b - y }, mark.width * 5 + 8);
 }
 const grow = (box, by) => ({ x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by });
 const NS = 'http://www.w3.org/2000/svg', svg = (tag, attributes) => { const node = document.createElementNS(NS, tag); for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value); return node; };
 /** What one mark looks like on screen. Each is a piece of its own, as large as it needs to be, so a highlighter blends with what lies under it. */
 function nodeOf(mark) {
  let node = nodes.get(mark); if (node) return node;
  const box = mark.kind === 'text' ? { x: mark.at.x, y: mark.at.y, width: mark.size, height: mark.size } : boundsOf(mark);
  if (mark.kind === 'blur') node = mark.patch.cloneNode(), node.getContext('2d').drawImage(mark.patch, 0, 0);
  else {
   node = svg('svg', { viewBox: `${box.x} ${box.y} ${Math.max(1, box.width)} ${Math.max(1, box.height)}`, preserveAspectRatio: 'none' });
   if (mark.kind === 'text') mark.lines.forEach((line, i) => { const text = svg('text', { x: mark.at.x, y: mark.at.y + mark.size * (.989 + 1.25 * i), 'font-size': mark.size, fill: mark.color, 'font-weight': 600, 'text-anchor': mark.rtl ? 'end' : 'start', direction: mark.rtl ? 'rtl' : 'ltr' }); text.style.whiteSpace = 'pre'; text.textContent = line; node.append(text); });
   else { node.append(svg('path', { d: C.pathOf(mark), fill: 'none', stroke: mark.color, 'stroke-width': mark.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); if (mark.blend) { node.style.mixBlendMode = mark.blend; node.style.opacity = mark.alpha; } }
  }
  Object.assign(node.style, { left: box.x / W * 100 + '%', top: box.y / H * 100 + '%', width: Math.max(1, box.width) / W * 100 + '%', height: Math.max(1, box.height) / H * 100 + '%' });
  nodes.set(mark, node); return node;
 }
 function draw() {
  marksBox.replaceChildren(...doc.marks.map(nodeOf), ...(live?.mark ? [nodeOf(live.mark)] : []));
  $('undo').disabled = !past.length; $('redo').disabled = !future.length; sizeNote(); tell();
 }
 const paths = new WeakMap();
 /** The same mark on a canvas whose units are the picture's pixels. */
 function paint(c, mark) {
  c.save();
  if (mark.kind === 'blur') { c.fillStyle = mark.fill; c.fillRect(mark.box.x, mark.box.y, mark.box.width, mark.box.height); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.drawImage(mark.patch, mark.box.x, mark.box.y, mark.box.width, mark.box.height); }
  else if (mark.kind === 'text') { c.font = `600 ${mark.size}px Inter, "Segoe UI", system-ui, sans-serif`; c.fillStyle = mark.color; c.textBaseline = 'alphabetic'; c.direction = mark.rtl ? 'rtl' : 'ltr'; c.textAlign = mark.rtl ? 'right' : 'left'; mark.lines.forEach((line, i) => c.fillText(line, mark.at.x, mark.at.y + mark.size * (.989 + 1.25 * i))); }
  else { if (!paths.has(mark)) paths.set(mark, new Path2D(C.pathOf(mark))); if (mark.blend) { c.globalCompositeOperation = mark.blend; c.globalAlpha = mark.alpha; } c.strokeStyle = mark.color; c.lineWidth = mark.width; c.lineCap = c.lineJoin = 'round'; c.stroke(paths.get(mark)); }
  c.restore();
 }
 const canvas = (width, height, often = false) => { const node = document.createElement('canvas'); node.width = Math.max(1, Math.round(width)); node.height = Math.max(1, Math.round(height)); const c = node.getContext('2d', often ? { willReadFrequently: true } : undefined); c.imageSmoothingQuality = 'high'; return [node, c]; };
 /** A part of the picture with `marks` on it, drawn at `width` x `height`. */
 function copyOf(box, width, height, marks, often) {
  const [node, c] = canvas(width, height, often); c.drawImage(base, box.x * vs, box.y * vs, box.width * vs, box.height * vs, 0, 0, node.width, node.height);
  c.scale(node.width / box.width, node.height / box.height); c.translate(-box.x, -box.y); for (const mark of marks) paint(c, mark); return [node, c];
 }
 /** Hidden for good: what takes its place is made from what stays visible around it and from chance, never from what was there (shot-editor-core.js hiddenPixels). `others`: the other hidden parts. */
 function hidden(box, seed, others) {
  const grid = C.hiddenGrid(box, dense), apart = Math.ceil(3 / vs), pieces = C.aroundOf(box, dense, apart), look = C.LOOK_AT, [, c] = canvas(pieces.length * look, look, true); c.imageSmoothingEnabled = false;
  pieces.forEach((piece, i) => { c.save(); c.beginPath(); c.rect(i * look, 0, look, look); c.clip(); c.drawImage(base, piece.x * vs, piece.y * vs, piece.width * vs, piece.height * vs, i * look, 0, look, look); c.restore(); });
  const made = C.hiddenPixels(c.getImageData(0, 0, pieces.length * look, look).data, pieces, box, grid, { seed, others, apart }), [few, f] = canvas(grid.across, grid.down); f.putImageData(new ImageData(made, grid.across, grid.down), 0, 0);
  const k = Math.min(16, 512 / Math.max(grid.across, grid.down)), [patch, p] = canvas(grid.across * k, grid.down * k); p.drawImage(few, 0, 0, patch.width, patch.height); return { patch, fill: C.hex(made[0], made[1], made[2]) };
 }


 // ---- drawing: the same three steps for the pointer and the keyboard ----
 const near = (a, b, by) => Math.hypot(a.x - b.x, a.y - b.y) < by, brush = () => WIDE[tool][weight] / Math.sqrt(cam.kx * cam.ky);
 function press(p, shift) {
  if (busy || phase !== 'open' || asking) return;
  if (tool === 'pick') { takeColor(p); return; }
  if (tool === 'text') { if (typing) endText(true); else startText(p); return; }
  if (!WIDE[tool] && tool !== 'blur') return;
  const width = WIDE[tool] ? brush() : 0;
  live = { from: p, seed: Math.floor(Math.random() * 1e9), mark: tool === 'pen' || tool === 'marker' ? { kind: tool, points: [p], color: color(), width, ...(tool === 'marker' ? glow(p) : {}) } : tool === 'arrow' ? { kind: 'arrow', from: p, to: p, color: color(), width } : null };
  if (live.mark) draw(); void shift;
 }
 /** The highlighter lets what is under it through: it darkens a light ground and lights up a dark one. */
 function glow(p) { const d = ctx.getImageData(C.clamp(Math.round(p.x * vs) - 6, 0, base.width - 1), C.clamp(Math.round(p.y * vs) - 6, 0, base.height - 1), 12, 12).data; let sum = 0, n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { sum += C.light(d[i], d[i + 1], d[i + 2]); n++; } return n && sum / n < 110 ? { blend: 'screen', alpha: .5 } : { blend: 'multiply', alpha: .8 }; }
 function drag(points, shift) {
  if (!live) return; const last = points[points.length - 1];
  if (tool === 'pen' || tool === 'marker') { const mark = live.mark, more = points.filter(p => !near(p, mark.points[mark.points.length - 1], .7 / cam.kx)); if (!more.length) return; live.mark = shift ? { ...mark, points: [live.from, C.straight(live.from, last, 'arrow')] } : { ...mark, points: [...mark.points, ...more] }; }
  else if (tool === 'arrow') live.mark = { ...live.mark, to: shift ? C.straight(live.from, last, 'arrow') : last };
  else { const box = C.boxOf(live.from, shift ? C.straight(live.from, last, 'box') : last); if (box.width * cam.kx < 3 || box.height * cam.ky < 3) { live.mark = null; draw(); return; } live.mark = tool === 'blur' ? { kind: 'blur', box: C.wholeBox(box, { width: W, height: H }) } : { kind: 'box', box, color: color(), width: brush() }; if (tool === 'blur') Object.assign(live.mark, { seed: live.seed }, hidden(live.mark.box, live.seed, partsOf(doc.marks))); }
  draw();
 }
 function lift(keep = true) { if (!live) return; const { mark } = live; live = null; if (keep && mark && !(mark.kind === 'arrow' && near(mark.from, mark.to, 4 / cam.kx))) commit({ ...doc, marks: mark.kind === 'blur' ? apartFrom([...doc.marks, mark]) : [...doc.marks, mark] }); else draw(); }
 const partsOf = (marks, not) => marks.filter(mark => mark.kind === 'blur' && mark !== not).map(mark => mark.box);
 /** One more hidden part: the ones before it no longer take a color from where it lies now. */
 const apartFrom = marks => marks.map((mark, i) => mark.kind === 'blur' && i < marks.length - 1 ? { ...mark, ...hidden(mark.box, mark.seed, partsOf(marks, mark)) } : mark);

 function startText(p) {
  const size = brush(), k = cam.ky; typing = { at: { x: p.x, y: p.y - size * .6 }, size }; type.hidden = false; type.textContent = ''; Object.assign(type.style, { left: cam.x + p.x * cam.kx + 'px', top: cam.y + typing.at.y * k + 'px', fontSize: size * k + 'px', color: color(), transform: `scaleX(${cam.kx / cam.ky})`, transformOrigin: '0 0' }); setTimeout(() => type.focus()); hideTip();
 }
 function endText(keep) {
  if (!typing) return; const { at, size } = typing, text = type.innerText.replace(/\r/g, '').replace(/\n+$/, ''), rtl = getComputedStyle(type).direction === 'rtl', width = type.offsetWidth / cam.kx; typing = null; type.hidden = true;
  if (keep && text.trim()) commit({ ...doc, marks: [...doc.marks, { kind: 'text', at: rtl ? { x: at.x + width, y: at.y } : at, lines: text.split('\n').slice(0, 60), size, color: color(), rtl }] }); document.body.focus();
 }

 // ---- crop ----
 function drawCut() {
  if (tool !== 'crop' || !cut) return; const { rect } = cam, x = cam.x + cut.x * cam.kx - rect.x, y = cam.y + cut.y * cam.ky - rect.y, size = { width: cut.width * cam.kx + 'px', height: cut.height * cam.ky + 'px' };
  Object.assign(cutroom.style, { left: rect.x - 14 + 'px', top: rect.y - 14 + 'px', width: rect.width + 28 + 'px', height: rect.height + 28 + 'px' }); Object.assign(cutBox.style, { left: x + 14 + 'px', top: y + 14 + 'px', ...size }); Object.assign($('shade').firstChild.style, { left: x + 'px', top: y + 'px', ...size }); sizeNote();
 }
 function setRatio(name) { ratio = name; const r = C.ratioOf(name, { width: W, height: H }); if (r > 0) cut = C.shaped(cut, r); drawCut(); options(); }
 function moveCut(name, dx, dy) { cut = C.dragCrop(cut, name, dx, dy, { width: W, height: H }, C.ratioOf(ratio, { width: W, height: H }), 8); drawCut(); }
 function applyCrop() {
  const box = C.wholeBox(cut, { width: W, height: H }), whole = box.width === W && box.height === H, before = doc.crop || full(); cut = null; tool = '';
  if (box.x !== before.x || box.y !== before.y || box.width !== before.width || box.height !== before.height) { const out = doc.out && { width: Math.max(1, Math.round(box.width * doc.out.width / before.width)), height: Math.max(1, Math.round(box.height * doc.out.height / before.height)) }; scroll = Math.max(0, scroll - box.y * cam.ky); scrollX = 0; zoom = 1; commit({ ...doc, crop: whole ? null : box, out }); }
 }

 // ---- the color picker: our own, from the picture's pixels ----
 function lensAt() {
  if (tool !== 'pick' || !pointer || phase !== 'open' || !over(pointer.x, pointer.y)) { lens.hidden = true; return; }
  const p = toPicture(pointer.x, pointer.y), x = C.clamp(Math.floor(p.x), 0, W - 1), y = C.clamp(Math.floor(p.y), 0, H - 1), c = lens.querySelector('canvas').getContext('2d', { willReadFrequently: true }); c.imageSmoothingEnabled = false; c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = getComputedStyle(root).getPropertyValue('--overlay') || '#333'; c.fillRect(0, 0, 11, 11);
  c.drawImage(base, (x - 5) * vs, (y - 5) * vs, 11 * vs, 11 * vs, 0, 0, 11, 11); for (const sheet of sheets?.shown.values() || []) if (sheet.node) c.drawImage(sheet.node, x - 5, y - 5 - sheet.y, 11, 11, 0, 0, 11, 11); c.setTransform(1, 0, 0, 1, 5 - x, 5 - y); for (const mark of doc.marks) paint(c, mark);
  const d = c.getImageData(5, 5, 1, 1).data; lastPick = C.hex(d[0], d[1], d[2]); lens.style.setProperty('--c', lastPick); lens.querySelector('b').lastChild.textContent = lastPick; lens.hidden = false;
  const w = 110, h = 138; let left = pointer.x + 18, up = pointer.y + 18; if (left + w > innerWidth - 8) left = pointer.x - 18 - w; if (up + h > innerHeight - 8) up = pointer.y - 18 - h; Object.assign(lens.style, { left: left + 'px', top: up + 'px' });
 }
 function takeColor(p) { pointer = { x: cam.x + p.x * cam.kx, y: cam.y + p.y * cam.ky }; lensAt(); if (!lastPick) return; api.send('copy-text', lastPick); keepOwn(lastPick); ink.pen = ink.marker = lastPick; options(); say(word('shots.hexCopied', { hex: lastPick })); }

 // ---- the last own color, and Acira's own picker for it (the one of the look settings, read when it is first opened: src/shotPicker) ----
 let shut = null, pickerScript = null;
 function keepOwn(hex) { hex = hex.toUpperCase(); if (hex === ownColor) return; ownColor = hex; api.send('own-color', hex); }
 function setInk(hex) { ink[inks()] = hex; if (typing) type.style.color = hex; for (const dot of choices.querySelectorAll('.dots .dot[role=radio]')) dot.setAttribute('aria-checked', String(dot.dataset.color === hex)); const own = $('own'); if (own) { own.dataset.on = String(!COLORS.some(([, value]) => value === hex)); if (own.dataset.on === 'true') own.style.setProperty('--c', hex); } }
 async function openPicker() {
  if (shut) { shut(); return; } hideTip(); const before = color(), start = ownColor || before; if (ownColor) setInk(ownColor);
  pickerScript ||= new Promise((resolve, reject) => { const node = make('script', { src: 'shot-picker.js' }); node.onload = resolve; node.onerror = () => { pickerScript = null; reject(new Error('no picker')); }; document.head.append(node); });
  let closed = false; shut = () => { closed = true; }; try { await pickerScript; } catch { shut = null; say(word('shots.failed')); return; } if (closed) { shut = null; return; }
  const box = make('div'), was = ownColor ? ownColor : before; pickerBox.replaceChildren(box); pickerBox.dataset.state = 'open'; pickerBox.hidden = false; const anchor = $('own');
  const words = Object.fromEntries(Object.entries(cfg.words).filter(([id]) => id.startsWith('owncolours.')));
  const take = globalThis.ShotPicker.open(box, { words, initial: start, title: word('shots.ownColor'), addLabel: word('shots.apply'), onPreview: setInk, onAdd: hex => { setInk(hex.toUpperCase()); keepOwn(hex); shut?.(); options(); }, onCancel: () => { setInk(was); shut?.(); } });
  const at = anchor.getBoundingClientRect(), w = pickerBox.offsetWidth, h = pickerBox.offsetHeight; Object.assign(pickerBox.style, { left: C.clamp(at.left + at.width / 2 - w / 2, 8, Math.max(8, innerWidth - w - 8)) + 'px', top: C.clamp(at.top - h - 10, 8, Math.max(8, innerHeight - h - 8)) + 'px' });
  anchor.setAttribute('aria-expanded', 'true'); pickerBox.querySelector('.aura-field')?.focus({ preventScroll: true });
  shut = how => { shut = null; if (how === 'back') setInk(was); else if (how === 'keep' && color() !== start) keepOwn(color());   /* a press beside it, or another tool, keeps what was picked; Cancel and Esc do not */ $('own')?.setAttribute('aria-expanded', 'false'); pickerBox.dataset.state = 'closing'; const gone = () => { if (shut || pickerBox.dataset.state !== 'closing') return; pickerBox.hidden = true; }; setTimeout(() => { take(); gone(); }, quick() ? 130 * (cfg.speed === 'fast' ? .5 : 1) : 0); $('own')?.focus({ preventScroll: true }); };
 }

 // ---- the text in the picture ----
 let asks = 0, lateTimer = 0;
 function readWords() {
  if (found && found.marks === doc.marks && !found.failed) { showWords(); return; }
  clearTimeout(lateTimer); const asked = found = { marks: doc.marks, lines: null, failed: false, quick: false, late: false, better: null, n: 0 }; wordsBox.replaceChildren(); options();
  void (async () => { if (cfg.text === 'page') { const lines = await linesHere().catch(() => null); if (found === asked) gotWords(lines); return; } const picture = doc.marks.length ? { png: await bytesOf(null, null), width: W, height: H, dense, preview: '' } : null; if (found === asked) { asked.n = ++asks; api.send('words', picture); } })().catch(() => { if (found === asked) gotWords(null); });
 }
 /** Windows: the system's reader through Chromium, a piece at a time (it takes no very tall picture whole); a line in the strip two pieces share belongs to the one that holds its middle. */
 async function linesHere() {
  const detector = new TextDetector(), lines = [], rows = 2000, more = 200;
  for (let y = 0; y < H; y += rows) { const last = y + rows + more >= H, h = last ? H - y : rows + more, from = y ? y + more / 2 : 0, to = last ? Infinity : y + rows + more / 2, node = await rowsOf(y, h); for (const { rawValue, boundingBox: box } of await detector.detect(node)) { const middle = y + box.y + box.height / 2; if (rawValue && middle >= from && middle < to) lines.push({ text: rawValue, x: box.x / W, y: (y + box.y) / H, width: box.width / W, height: box.height / H }); } if (last) break; }
  return lines;
 }
 const canRead = async () => { try { await new TextDetector().detect(canvas(64, 32)[0]); return true; } catch { return false; } };
 /** The lines, as they come: a quick set first where the exact one takes its time (a Mac prepares its reader for about a minute, once). The exact ones take the quick ones' place, but never a selection away. */
 function gotWords(lines, quick, n) {
  const f = found; if (!f || n && n !== f.n || f.lines && !f.quick) return; const good = Array.isArray(lines);
  if (f.quick && !quick) { clearTimeout(lateTimer); if (!good) { f.quick = f.late = false; options(); return; } if (picked()) { f.better = lines; return; } takeBetter(lines); return; }
  f.quick = !!quick; f.failed = !good; f.lines = good ? lines : null; if (quick) lateTimer = setTimeout(() => { if (found === f && f.quick) { f.late = true; options(); } }, 80000);
  if (f.failed) options(); else showWords();
 }
 function takeBetter(lines) { Object.assign(found, { lines, quick: false, late: false, better: null }); showWords(); if (tool === 'words') say(word('shots.exactRead')); }
 function showWords() {
  if (tool !== 'words' || !found?.lines) return; const w = W / dense, h = H / dense, meter = canvas(1, 1)[1];
  wordsBox.replaceChildren(...found.lines.flatMap((line, i) => { const size = Math.max(4, line.height * h * .86); meter.font = `400 ${size}px Inter, "Segoe UI", sans-serif`; const node = make('span', { dir: 'auto' }, line.text); Object.assign(node.style, { left: line.x * w + 'px', top: line.y * h + 'px', height: line.height * h + 'px', lineHeight: line.height * h + 'px', fontSize: size + 'px', transform: `scaleX(${line.width * w / Math.max(1, meter.measureText(line.text).width)})` }); return i ? [document.createTextNode('\n'), node] : [node]; })); options();
 }
 const picked = () => { const s = getSelection(); return s && !s.isCollapsed && wordsBox.contains(s.anchorNode) ? s.toString() : ''; };
 function copyWords() { const text = picked() || found?.lines?.map(line => line.text).join('\n') || ''; if (!text) return; api.send('copy-text', text); say(word('shots.textCopied')); }

 // ---- the finished picture ----
 const png = node => new Promise((resolve, reject) => node.toBlob(blob => (blob ? blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject) : reject(new Error('no picture'))), 'image/png'));
 /** The PNG of `crop` at `out` with every mark on it, at the picture's full size. */
 async function bytesOf(crop, out) {
  const c = crop || full(), size = out || c, same = Math.round(size.width) === Math.round(c.width) && Math.round(size.height) === Math.round(c.height), opened = large ? C.openPng(source) : null;
  if (!opened) { let [node] = copyOf(c, c.width, c.height, doc.marks); if (!same) { const [small, s] = canvas(size.width, size.height); s.drawImage(node, 0, 0, small.width, small.height); node = small; } return png(node); }
  const [, b] = canvas(W, C.BAND, true), marks = doc.marks.map(mark => [mark, mark.kind === 'text' ? { y: mark.at.y - mark.size, height: mark.size * (mark.lines.length * 1.25 + 2) } : boundsOf(mark)]);
  async function* rows() { for await (const band of C.pngBands(opened, C.BAND)) { const from = Math.max(band.y, c.y), to = Math.min(band.y + band.height, c.y + c.height); if (to <= from) continue; b.setTransform(1, 0, 0, 1, 0, 0); b.putImageData(new ImageData(band.data, W, band.height), 0, 0); b.setTransform(1, 0, 0, 1, 0, -band.y); for (const [mark, box] of marks) if (box.y < band.y + band.height && box.y + box.height > band.y) paint(b, mark); yield { height: to - from, data: b.getImageData(c.x, from - band.y, c.width, to - from).data }; await new Promise(resolve => setTimeout(resolve)); } }
  return C.writePng(Math.round(size.width), Math.round(size.height), same ? rows() : C.resizedBands(rows(), c.width, c.height, size.width, size.height));
 }
 /** What Done and Save hand over: null when nothing was changed (the picture as it was taken). */
 async function result() {
  if (doc === first || !doc.crop && !doc.out && !doc.marks.length) return null;
  const c = doc.crop || full(), out = outOf(), side = Math.min(c.width, c.height), square = { x: c.x + (c.width - side) / 2, y: c.y, width: side, height: side }, preview = copyOf(square, 176, 176, doc.marks)[0].toDataURL('image/png');
  return { png: await bytesOf(doc.crop, doc.out), width: out.width, height: out.height, dense: dense * out.width / c.width, preview };
 }
 async function done() {
  if (busy || phase !== 'open') return; closeTools(); setAsking(false); busy = true; hideTip();
  if (large && doc !== first) { say(word('shots.working'), 0); await new Promise(resolve => setTimeout(resolve, 30)); try { const picture = await result(); say(''); await leave(Promise.resolve(api.send('done', picture))); } catch { say(word('shots.failed')); } busy = false; return; }
  const work = result().then(picture => api.send('done', picture)); await new Promise(resolve => requestAnimationFrame(resolve)); await leave(work); busy = false;
 }
 async function save() { if (busy || phase !== 'open') return; closeTools(); busy = true; sync(); if (large) say(word('shots.working'), 0); try { api.send('save', await result()); } catch { busy = false; sync(); say(word('shots.failed')); } }
 function saved(state) { busy = false; sync(); if (state.folder) { clean = doc; tell(); say(word('shots.savedTo', { folder: state.folder })); } else if (state.failed) say(word('screenshot.saveFailed')); else say(''); }
 function back() { if (phase === 'leaving') return; api.send('back'); void leave(); }

 // ---- the rows ----
 const TOOL_WORD = { crop: 'shots.crop', resize: 'shots.resize', pen: 'shots.pen', marker: 'shots.marker', arrow: 'shots.arrow', box: 'shots.box', text: 'shots.text', blur: 'shots.blur', pick: 'shots.pick', words: 'shots.words' };
 function keysRow() {
  const spoken = shortcut => shortcut.replace('⇧⌘', 'Shift+Meta+').replace('⌘', 'Meta+').replace('↩', 'Enter').replace('Ctrl', 'Control').replace('Esc', 'Escape');
  const key = (id, name, shortcut, run) => make('button', { id, class: 'key', type: 'button', 'aria-label': name, 'aria-keyshortcuts': spoken(shortcut), 'data-tip': name, 'data-key': shortcut, html: ICONS[id.replace('tool-', '')], onclick: run });
  $('tools').setAttribute('aria-label', word('shots.editor')); $('tools').replaceChildren(...TOOLS.flatMap((group, i) => { const keys = group.filter(id => id !== 'words' || cfg.text).map(id => { const node = key('tool-' + id, word(TOOL_WORD[id]), KEYS[id], () => setTool(tool === id ? '' : id)); node.setAttribute('aria-pressed', 'false'); return node; }); return i ? [make('div', { class: 'bar' }), ...keys] : keys; }));
  $('acts').replaceChildren(key('undo', word('shots.undo'), cfg.mac ? '⌘Z' : 'Ctrl+Z', () => step(true)), key('redo', word('shots.redo'), cfg.mac ? '⇧⌘Z' : 'Ctrl+Y', () => step(false)), make('div', { style: 'width:6px' }), make('button', { id: 'save', class: 'word', type: 'button', 'aria-keyshortcuts': spoken(cfg.mac ? '⌘S' : 'Ctrl+S'), 'data-tip': word('shots.saveTip'), 'data-key': cfg.mac ? '⌘S' : 'Ctrl+S', onclick: () => void save() }, word('shots.save')), make('div', { style: 'width:4px' }), make('button', { id: 'done', class: 'word main', type: 'button', 'aria-keyshortcuts': 'Enter', 'data-tip': word('shots.doneTip'), 'data-key': cfg.mac ? '↩' : 'Enter', onclick: () => void done() }, word('shots.done')), make('div', { class: 'bar' }), key('close', word('app.close'), 'Esc', close));
  Object.assign(zoomKey.dataset, { tip: word('shots.fit'), key: cfg.mac ? '⌘0' : 'Ctrl+0' }); zoomKey.setAttribute('aria-keyshortcuts', spoken(zoomKey.dataset.key)); zoomKey.onclick = () => zoomTo(1, undefined, undefined, true);
 }
 const sync = () => { $('save').disabled = busy; };
 /** One of several: a click or its key chooses, the arrows walk. Each has a value, a name, what it shows, a class and its key. */
 const radios = (label, items, now, choose, cls) => { const box = make('div', { class: cls, role: 'radiogroup', 'aria-label': label }); items.forEach(([value, name, inner, itemClass, shortcut], i) => box.append(make('button', { type: 'button', role: 'radio', class: itemClass, 'aria-checked': String(value === now), 'aria-label': name, 'data-tip': inner ? name : undefined, 'data-key': shortcut || undefined, 'aria-keyshortcuts': shortcut || undefined, tabindex: value === now || !i && !items.some(([other]) => other === now) ? '0' : '-1', onclick: () => choose(value) }, inner || name))); box.addEventListener('keydown', event => { const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]; if (!by) return; event.preventDefault(); event.stopPropagation(); const at = items.findIndex(([value]) => value === now), next = (at + by * (root.dir === 'rtl' && event.key.includes('t') && !event.key.includes('p') ? -1 : 1) + items.length) % items.length; choose(items[next][0]); choices.querySelectorAll('.' + cls + ' button')[next]?.focus(); }); return box; };
 let shownFor = '', rowTimer = 0;
 /** What the chosen tool can be told, in the row under the picture. */
 function options() {
  const items = [];
  if (asking) items.push(make('span', { class: 'say' }, word('shots.discard')), make('button', { class: 'word', type: 'button', id: 'keep', onclick: () => setAsking(false) }, word('shots.keep')), make('button', { class: 'word', type: 'button', onclick: back }, word('shots.drop')));
  else if (WIDE[tool]) {
   const now = color(), dots = radios(word('shots.color'), COLORS.map(([name, value], i) => [value, word('shots.' + name), make('i', { style: `--c:${value}` }), 'dot', String(i + 1)]), now, value => { shut?.(); setInk(value); options(); }, 'dots'); for (const [at, dot] of [...dots.children].entries()) dot.dataset.color = COLORS[at][1];
   const mine = !COLORS.some(([, value]) => value === now), own = make('button', { id: 'own', class: 'dot own', type: 'button', 'aria-label': word('shots.ownColor'), 'aria-haspopup': 'dialog', 'aria-expanded': String(!!shut), 'aria-keyshortcuts': '8', 'data-tip': word('shots.ownColor'), 'data-key': '8', 'data-on': String(mine), style: mine || ownColor ? `--c:${mine ? now : ownColor}` : undefined, onclick: () => void openPicker() }, make('i'));
   items.push(dots, own, make('div', { class: 'bar', style: 'margin:0' }),
    radios(word('shots.width3'), ['shots.thin', 'shots.medium', 'shots.thick'].map((id, i) => [i, word(id), make('i', { style: `height:${[1.5, 3, 5.5][i]}px` }), 'wide', ['[', '', ']'][i]]), weight, value => { weight = value; options(); }, 'group'));
  } else if (tool === 'blur') items.push(make('span', { class: 'say' }, word('shots.blurHint')));
  else if (tool === 'pick') items.push(...(ownColor ? [make('span', { class: 'chip', style: `--c:${ownColor}` }), make('span', { class: 'say' }, ownColor)] : [make('span', { class: 'say' }, word('shots.pickHint'))]));
  else if (tool === 'crop') items.push(radios(word('shots.shape'), [['free', word('shots.free')], ['square', '1:1'], ['wide', '16:9'], ['own', word('shots.original')]], ratio, setRatio, 'seg'), make('button', { class: 'word', type: 'button', onclick: () => setTool('') }, word('shots.apply')));
  else if (tool === 'resize') items.push(sizeFields());
  else if (tool === 'words') items.push(...(found?.failed ? [make('span', { class: 'say' }, word('shots.failed'))] : !found?.lines ? [make('span', { class: 'say' }, word('shots.reading'))] : !found.lines.length ? [make('span', { class: 'say' }, word('shots.noText'))] : [make('span', { class: 'say' }, word(found.late ? 'shots.quickLate' : found.quick ? 'shots.quickRead' : 'shots.wordsHint')), make('button', { class: 'word', type: 'button', id: 'copywords', onclick: copyWords }, word(picked() ? 'shots.copyPart' : 'shots.copyAll'))]));
  const what = asking ? 'ask' : tool, put = () => { choices.replaceChildren(...items); choices.classList.remove('swap'); fitFoot(); };
  clearTimeout(rowTimer);   // a newer row (text that is read faster than the old row fades) is never put back by an older one
  if (what === shownFor || !quick() || phase !== 'open') put(); else { choices.classList.add('swap'); rowTimer = setTimeout(put, 90); } shownFor = what; document.body.classList.toggle('reads', tool === 'words');
 }
 let linked = true;
 function sizeFields() {
  const from = doc.crop || full(), now = outOf(), field = (id, value, label, cls) => make('input', { id, class: cls, type: 'text', inputmode: 'numeric', 'aria-label': label, value, autocomplete: 'off' });
  const w = field('rw', now.width, word('shots.width')), h = field('rh', now.height, word('shots.height')), p = field('rp', Math.round(now.width / from.width * 100), word('shots.percent'), 'short'); let next = now;
  const typed = (side, node) => () => { const size = C.sizeFor(from, next, side, node.value.replace(',', '.'), linked); if (!size) return; next = size; if (node !== w) w.value = size.width; if (node !== h) h.value = size.height; if (node !== p) p.value = Math.round(size.width / from.width * 100); sizeNote(size); };
  const take = () => { if (next.width === outOf().width && next.height === outOf().height) return; const same = next.width === from.width && next.height === from.height; commit({ ...doc, out: same ? null : next }); glide(); w.value = next.width; h.value = next.height; };
  for (const [side, node] of [['width', w], ['height', h], ['percent', p]]) { node.addEventListener('input', typed(side, node)); node.addEventListener('change', take); node.addEventListener('focus', () => node.select()); node.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); take(); node.select(); } else if (event.key === 'Escape') { event.preventDefault(); next = outOf(); setTool(''); } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); node.value = Math.max(1, Math.round(Number(node.value) || 0) + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1)); typed(side, node)(); } }); }
  const link = make('button', { type: 'button', class: 'key', style: 'width:28px;height:28px;border-radius:9px', 'aria-pressed': String(linked), 'aria-label': word('shots.link'), 'data-tip': word('shots.link'), html: ICONS.link, onclick: () => { linked = !linked; link.setAttribute('aria-pressed', String(linked)); if (linked) { typed('width', w)(); take(); } } });
  return make('div', { class: 'box' }, w, link, h, make('span', {}, 'px'), make('div', { class: 'bar' }), p, make('span', {}, '%'));
 }
 function sizeNote(size) { if (noteTimer) return; const s = size || (tool === 'crop' && cut ? C.wholeBox(cut, { width: W, height: H }) : outOf()); note.textContent = `${s.width} × ${s.height}`; fitFoot(); }
 function say(text, ms = 2200) { clearTimeout(noteTimer); noteTimer = 0; if (!text) { sizeNote(); return; } note.textContent = text; noteTimer = setTimeout(() => { noteTimer = 0; sizeNote(); }, ms || 600000); fitFoot(); }
 function closeTools() { endText(true); lift(false); if (tool === 'crop') { applyCrop(); glide(); } if (tool) setTool(''); }
 function setTool(next, keep = true) {
  if (busy || phase === 'leaving') return; endText(true); lift(false); setAsking(false); if (shut) shut('keep');
  const before = tool; if (before === 'crop' && keep) applyCrop(); cut = null; tool = next; cross.hidden = true; getSelection()?.removeAllRanges();
  if (tool === 'crop') { cut = { ...(doc.crop || full()) }; ratio = 'free'; if (doc.crop) scroll = scrollX = 0; }
  root.dataset.tool = tool; for (const node of $('tools').querySelectorAll('.key')) node.setAttribute('aria-pressed', String(node.id === 'tool-' + tool)); $('tools').querySelector('.key')?.blur;
  options(); if (before === 'crop' || tool === 'crop') glide(); sizeNote(); lensAt(); if (tool === 'words') readWords(); if (tool === 'resize') setTimeout(() => $('rw')?.focus(), quick() ? 100 : 0);
 }
 function setAsking(on) { if (asking === on) return; asking = on; if (!on && phase === 'open') api.send('stay'); options(); if (on) setTimeout(() => $('keep')?.focus(), 100); }
 /** Out, by the x, Escape, a press beside the plate or Cmd W. What was drawn goes along: copied as Done copies it, and the notice says so. */
 function close() { if (phase === 'opening') { back(); return; } if (busy || phase !== 'open') return; closeTools(); if (changed()) void done(); else back(); }
 /** Escape: one step back (the picker, a question, words being typed, a line being drawn, the tool), then out. `beside`: a press beside the plate, which keeps a crop box that is being set. */
 function escape(beside = false) {
  if (phase === 'opening') { back(); return; } if (shut) { shut('back'); return; } if (asking) { setAsking(false); return; } if (typing) { endText(true); return; } if (live) { lift(false); return; } if (tool) { setTool('', beside); return; } close();
 }
 /** The page under it is gone, or pictures of pages have to go (Privacy mode): what was drawn is handed over without a movement. */
 async function finish() { if (phase === 'leaving' || phase === 'gone') return; closeTools(); phase = 'leaving'; shut?.(); try { api.send('done', await result()); } catch { /* the picture as it was taken stays copied */ } api.send('closed'); }

 // ---- names of the keys ----
 let tipTimer = 0; const hideTip = () => { clearTimeout(tipTimer); tip.classList.remove('show'); };
 function tipFor(node) {
  hideTip(); if (!node?.dataset?.tip || phase !== 'open' || hold || live || shut) return;
  tipTimer = setTimeout(() => { if (!node.isConnected) return; const r = node.getBoundingClientRect(), below = r.top < innerHeight / 2; tip.replaceChildren(node.dataset.tip, ...(node.dataset.key ? [make('kbd', {}, node.dataset.key)] : [])); const w = tip.offsetWidth; Object.assign(tip.style, { left: C.clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px', top: (below ? r.bottom + 8 : r.top - 34) + 'px' }); tip.classList.add('show'); }, 420);
 }
 addEventListener('pointerover', event => { delete root.dataset.keys; tipFor(event.target.closest?.('[data-tip]')); });
 addEventListener('focusin', event => { if (event.target.matches?.('[data-tip]:focus-visible')) tipFor(event.target); }); addEventListener('focusout', hideTip);

 // ---- the pointer ----
 addEventListener('pointerdown', event => {
  hideTip(); root.dataset.inputModality = 'pointer'; if (event.button || phase !== 'open') return; if (shut && !pickerBox.contains(event.target)) { if (!event.target.closest?.('#own')) shut('keep'); if (event.target === scrim) return; } if (pickerBox.contains(event.target)) return; const handle = event.target.closest('#cut b,#cut');
  if (handle && tool === 'crop') { hold = { part: handle.dataset.part || 'move', x: event.clientX, y: event.clientY, box: { ...cut } }; cutBox.classList.add('held'); cutBox.setPointerCapture(event.pointerId); event.preventDefault(); return; }
  if (event.target === slide || event.target === slideX) return;
  if (event.target === scrim) { escape(true); return; }
  if (pic.contains(event.target) && tool && tool !== 'words' && over(event.clientX, event.clientY)) { event.preventDefault(); if (typing) { endText(true); return; } pointer = { x: event.clientX, y: event.clientY }; pic.setPointerCapture(event.pointerId); press(toPicture(event.clientX, event.clientY), event.shiftKey); }
  else if (pic.contains(event.target) && !tool && (most > 1 || mostX > 1)) { hold = { pan: true, x: event.clientX, y: event.clientY, scroll, scrollX }; pic.setPointerCapture(event.pointerId); pic.classList.add('held'); }
  else if (typing && !type.contains(event.target) && !foot.contains(event.target)) endText(true);
 });
 addEventListener('pointermove', event => {
  pointer = { x: event.clientX, y: event.clientY }; if (cross.hidden === false) cross.hidden = true;
  if (hold?.pan) { scrollTo(hold.scroll - event.clientY + hold.y, hold.scrollX - event.clientX + hold.x); return; }
  if (hold) { cut = { ...hold.box }; moveCut(hold.part, (event.clientX - hold.x) / cam.kx, (event.clientY - hold.y) / cam.ky); return; }
  if (live) { drag((event.getCoalescedEvents?.().length ? event.getCoalescedEvents() : [event]).map(e => toPicture(e.clientX, e.clientY)), event.shiftKey); return; }
  if (tool === 'pick') lensAt();
 });
 addEventListener('pointerup', () => { if (hold) { hold = null; cutBox.classList.remove('held'); pic.classList.remove('held'); } lift(true); });
 addEventListener('pointercancel', () => { hold = null; cutBox.classList.remove('held'); pic.classList.remove('held'); lift(false); });
 addEventListener('wheel', event => {
  if (event.target.closest?.('#picker')) return; event.preventDefault(); const lines = event.deltaMode === 1 ? 18 : 1, dx = event.deltaX * lines, dy = event.deltaY * lines;
  if (event.ctrlKey || event.metaKey) { zoomTo(zoom * Math.exp(-C.clamp(dy, -24, 24) * .0125), ...(over(event.clientX, event.clientY) ? [event.clientX, event.clientY] : [])); return; }   // two fingers on a touchpad come as Ctrl and the wheel
  if (phase !== 'open' || live || typing) return; if (event.shiftKey && !dx) scrollTo(scroll, scrollX + dy); else scrollTo(scroll + dy, scrollX + dx);
 }, { passive: false });
 for (const [node, across] of [[slide, false], [slideX, true]]) node.addEventListener('pointerdown', event => {
  const from = across ? event.clientX : event.clientY, start = across ? scrollX : scroll, track = across ? cam.rect.width - slideX.offsetWidth : cam.rect.height - slide.offsetHeight; node.setPointerCapture(event.pointerId);
  node.onpointermove = move => { const by = (across ? move.clientX : move.clientY) - from; if (across) scrollTo(scroll, start + by / track * mostX); else scrollTo(start + by / track * most); }; node.onpointerup = node.onpointercancel = () => { node.onpointermove = null; };
 });
 addEventListener('contextmenu', event => event.preventDefault()); addEventListener('dragstart', event => event.preventDefault());
 document.addEventListener('selectionchange', () => { const node = $('copywords'); if (node) node.textContent = word(picked() ? 'shots.copyPart' : 'shots.copyAll'); if (found?.better && !picked()) takeBetter(found.better); });
 type.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); endText(true); } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); endText(true); } });

 // ---- the keyboard: everything above without a pointer ----
 const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
 function crossKey(event) {   // arrows move a cross over the picture, Space or Enter presses there and lets go again
  const by = ARROWS[event.key], draws = WIDE[tool] || tool === 'blur' || tool === 'pick'; if (!draws) return false;
  if (by) { if (cross.hidden) { cross.hidden = false; if (!pointer || !over(pointer.x, pointer.y)) pointer = { x: cam.rect.x + cam.rect.width / 2, y: cam.rect.y + cam.rect.height / 2 }; } else { const far = event.shiftKey ? 24 : 4; pointer = { x: C.clamp(pointer.x + by[0] * far, cam.rect.x, cam.rect.x + cam.rect.width - 1), y: C.clamp(pointer.y + by[1] * far, cam.rect.y, cam.rect.y + cam.rect.height - 1) }; } Object.assign(cross.style, { left: pointer.x + 'px', top: pointer.y + 'px' }); if (live) drag([toPicture(pointer.x, pointer.y)], false); lensAt(); return true; }
  if ((event.key === ' ' || event.key === 'Enter') && !cross.hidden) { if (live) lift(true); else press(toPicture(pointer.x, pointer.y)); return true; } return false;
 }
 addEventListener('keydown', event => {
  root.dataset.inputModality = 'keyboard'; if (event.defaultPrevented || event.isComposing || phase === 'leaving') return; if (shut && pickerBox.contains(event.target)) return; const mod = event.metaKey || event.ctrlKey, key = event.key.length === 1 ? event.key.toLowerCase() : event.key, take = run => { event.preventDefault(); hideTip(); run(); };
  if (key === 'Escape') { take(() => escape()); return; } if (phase !== 'open') { event.preventDefault(); return; }
  const nearer = key === '+' || key === '=' ? 1 : key === '-' || key === '_' ? -1 : key === '0' ? 0 : null; if (nearer !== null && !event.altKey) { take(() => { if (nearer) zoomBy(nearer); else zoomTo(1, undefined, undefined, true); }); return; }
  if (mod) { if (key === 'z') take(() => step(!event.shiftKey)); else if (key === 'y') take(() => step(false)); else if (key === 's') take(() => void save()); else if (key === 'c') take(() => (tool === 'words' ? copyWords() : void done())); else if (key === 'a' && tool === 'words') take(() => getSelection().selectAllChildren(wordsBox)); return; }
  if (event.altKey || asking && key !== 'Enter' && key !== 'Tab') return;
  if (crossKey(event)) { event.preventDefault(); return; }
  if (tool === 'crop' && ARROWS[key]) { take(() => { const [x, y] = ARROWS[key], far = event.shiftKey ? 10 : 1; moveCut('move', x * far, y * far); }); return; }
  if (key === 'Enter' && !event.target.closest?.('button')) { take(() => (tool === 'crop' ? setTool('') : void done())); return; }
  if ((most || mostX) && !event.target.closest?.('[role=radiogroup]')) { const page = cam.rect.height * .85, to = { ArrowDown: scroll + 48, ArrowUp: scroll - 48, PageDown: scroll + page, PageUp: scroll - page, Home: 0, End: most }[key], side = mostX ? { ArrowRight: scrollX + 48, ArrowLeft: scrollX - 48 }[key] : undefined; if (to !== undefined || side !== undefined) { take(() => scrollTo(to ?? scroll, side)); return; } }
  if (event.shiftKey) return; const wanted = Object.keys(KEYS).find(id => KEYS[id].toLowerCase() === key && $('tool-' + id)); if (wanted) { take(() => setTool(tool === wanted ? '' : wanted)); return; }
  if (WIDE[tool] && /^[1-7]$/.test(key)) take(() => { shut?.(); setInk(COLORS[key - 1][1]); options(); }); else if (WIDE[tool] && key === '8') take(() => void openPicker()); else if (WIDE[tool] && (key === '[' || key === ']')) take(() => { weight = C.clamp(weight + (key === ']' ? 1 : -1), 0, 2); options(); });
 });
 addEventListener('resize', () => { if (cfg?.thumb && seen) { cfg.thumb.x += (innerWidth - seen.x) / 2; cfg.thumb.y += innerHeight - seen.y; /* the notice stands at the middle of the page's lower edge */ } seen = { x: innerWidth, y: innerHeight }; if (cfg && phase !== 'opening') { glideNow?.trip.stop(); glideNow = null; cutroom.style.opacity = ''; endText(true); place(true); } else if (cfg) place(true); });

 // ---- opening ----
 async function load(state) {
  source = state.png; large = C.isLarge(W, H); vs = C.viewScale(W, H); base.width = Math.round(W * vs); base.height = Math.round(H * vs); ctx = base.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingQuality = 'high';
  const opened = large ? C.openPng(source) : null;
  if (!opened) { const bitmap = await createImageBitmap(new Blob([source], { type: 'image/png' })); ctx.drawImage(bitmap, 0, 0, base.width, base.height); bitmap.close(); return Promise.resolve(); }
  /* a very large page: its top is there at once, the rest follows band by band. Each band is kept packed for the full-size view of what is on screen; it begins with the last row of the one above, so no seam shows. */
  const [node, c] = canvas(W, C.BAND + 1, true), mine = sheets = { all: [], shown: new Map(), count: Math.ceil(H / C.BAND), done: null }; let shown, packed = Promise.resolve(); const top = new Promise(resolve => { shown = resolve; });
  mine.done = (async () => {
   for await (const band of C.pngBands(opened, C.BAND)) {
    if (phase === 'gone') return; await packed; if (band.y) c.drawImage(node, 0, C.BAND, W, 1, 0, 0, W, 1); else c.clearRect(0, 0, W, 1); c.putImageData(new ImageData(band.data, W, band.height), 0, 1);
    ctx.drawImage(node, 0, 1, W, band.height, 0, band.y * vs, base.width, band.height * vs); let sheet = node; if (band.height < C.BAND) { const [less, l] = canvas(W, band.height + 1); l.drawImage(node, 0, 0); sheet = less; }
    const n = band.y / C.BAND, y = band.y - 1, height = band.height + 1; packed = new Promise(resolve => sheet.toBlob(blob => { if (blob) mine.all[n] = { blob, y, height }; if (cam && phase !== 'gone') void sharpen(); resolve(); }, 'image/png'));
    if (band.y * vs > 1400 * vs / .4) { await packed; shown(); } await new Promise(resolve => setTimeout(resolve));
   }
   await packed; shown();
  })().catch(() => shown());
  return top;
 }
 function dress(state) {
  for (const [name, value] of Object.entries(state.vars || {})) root.style.setProperty(name, value);
  root.dataset.theme = state.theme; root.dataset.material = state.material; root.dir = state.dir; root.lang = state.lang; root.dataset.tool = '';
  if (!C.moveMs(state.speed)) document.body.classList.add('still');
  if (state.material === 'glass' && state.under) { const image = new Image(); image.onload = () => { const k = .25; still.width = Math.ceil(innerWidth * k); still.height = Math.ceil(innerHeight * k); const c = still.getContext('2d'); c.filter = `blur(${32 * k}px) saturate(${state.theme === 'light' ? 1.7 : 2.4}) brightness(${state.theme === 'light' ? 1 : .5})`; c.drawImage(image, -24 * k, -24 * k, still.width + 48 * k, still.height + 48 * k); }; image.src = state.under; return image.decode().catch(() => {}); }
  return null;
 }
 /** The picture, as soon as the pointer is on the notice: ready before Edit is pressed. */
 function prepare(state) { W = state.width; H = state.height; dense = state.dense > 0 ? state.dense : 1; Object.assign(pic.style, { width: W / dense + 'px', height: H / dense + 'px' }); return loaded = load(state); }
 async function open(state) {
  cfg = state; seen = { x: innerWidth, y: innerHeight }; if (!loaded) prepare(state); if (state.text === 'page' && !await canRead()) state.text = '';
  keysRow(); await Promise.all([dress(state), document.fonts.load('500 13px Inter').catch(() => {}), loaded]); percent = new Intl.NumberFormat(state.lang || 'en', { style: 'percent', maximumFractionDigits: 0 }); ownColor = /^#[\dA-F]{6}$/.test(state.own || '') ? state.own : '';
  place(); options(); settle(rest()); draw(); const first = sharpen(); if (first) await Promise.race([first, new Promise(resolve => setTimeout(resolve, 250))]);
  const coming = arrive(); document.body.classList.add('on'); requestAnimationFrame(() => api.send('shown')); await coming;
 }
 api.on(state => {
  if (!state || typeof state !== 'object') return;
  if (state.type === 'prepare' && !loaded) void prepare(state).catch(() => {});
  else if (state.type === 'open' && !cfg) void open(state).catch(() => { phase = 'gone'; api.send('closed'); });
  else if (state.type === 'saved') saved(state); else if (state.type === 'words') gotWords(state.lines, state.quick, state.n); else if (state.type === 'landed') onLanded(state);
  else if (state.type === 'leave') { if (phase === 'leaving') return; if (!state.next) close(); else if (changed() || busy || tool === 'crop' || typing) { closeTools(); setAsking(true); } else back(); }   // a newer screenshot wants this place, and it is what is copied now: the one case that asks
  else if (state.type === 'finish') void finish();
 });
 addEventListener('load', () => api.send('ready'));
 if (document.readyState === 'complete') api.send('ready');
 globalThis.__shot = { get doc() { return doc; }, get cam() { return cam; }, get tool() { return tool; }, get phase() { return phase; }, get trip() { return moving; }, get sheets() { return sheets; }, get zoom() { return zoom; }, get scroll() { return [scroll, scrollX, most, mostX]; }, get inks() { return { ...ink, own: ownColor }; }, get found() { return found; }, setTool, zoomTo, bytesOf, C };
})();
