'use strict';
// The screenshot editor's sums (desktop/shot-editor.html): no page and no Electron in here. The page loads it as a plain script; a test requires it and reads globalThis.ShotCore
// (the package's .js files are modules to Node, so nothing comes back from require itself; tests/shot-editor-core.test.cjs).
//  - where the picture lies and how it flies out of the notice's small picture and back into it
//  - the crop box, the new size, the shapes of what is drawn (one path for the screen and for the finished picture)
//  - a PNG read and written a band of rows at a time, so a page of 100 megapixels is never held unpacked
(function (root, make) { const api = make(); if (typeof module === 'object' && module.exports) module.exports = api; else root.ShotCore = api; })(typeof self === 'object' ? self : globalThis, () => {
 const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
 const lerp = (a, b, p) => a + (b - a) * p;

 // ---- sizes ----
 /** A picture above this is not held whole: a small view of all of it lies underneath, what is on screen is laid over it band by band at full size, and the edits are put on the full picture at the end. */
 const VIEW_PIXELS = 24_000_000, UNDER_PIXELS = 8_000_000, CANVAS_SIDE = 16384, MAX_PIXELS = 100_000_000, MAX_SIDE = 32768;
 const isLarge = (width, height) => width * height > VIEW_PIXELS || width > CANVAS_SIDE || height > CANVAS_SIDE;
 /** How much smaller the view underneath is: 1 for an ordinary picture. A band of rows is a whole number of the view's rows, so no seam shows between two. */
 const BAND = 512, viewScale = (width, height) => (isLarge(width, height) ? Math.max(1, Math.floor(Math.min(1, CANVAS_SIDE / height, CANVAS_SIDE / width, Math.sqrt(UNDER_PIXELS / (width * height))) * BAND)) / BAND : 1);
 /** The picture whole in its room, never larger than it was on screen (`dense`: its pixels per screen point); a page much taller than the room keeps a width that can be read and is scrolled. */
 function fit(picture, room, dense = 1) {
  const natural = 1 / dense, whole = Math.min(natural, room.width / picture.width, room.height / picture.height);
  const wide = Math.min(natural, room.width / picture.width), tall = picture.height * wide > room.height * 1.9;
  return { scale: tall ? wide : whole, tall };
 }

 /** How far in and out: 1 is the picture as it opens (`base`: screen points per picture pixel there). In: 8 screen pixels for one of the picture's. Out: a tall page until it is whole. */
 function zoomRange(base, tallest, room, screen = 1) { return { least: Math.min(1, room / tallest), most: Math.max(1, 8 / (base * screen)) }; }
 const zoomStep = (zoom, way, range) => { const steps = [.1, .15, .25, .35, .5, .75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32], next = way > 0 ? steps.find(step => step > zoom * 1.01) : [...steps].reverse().find(step => step < zoom * .99); return clamp(next ?? zoom, range.least, range.most); };
 /** The bands of `count` that lie in rows `from` to `to`, with one more on each side. */
 const bandsAt = (from, to, count) => { const first = Math.max(0, Math.floor(from / BAND) - 1), last = Math.min(count - 1, Math.floor(to / BAND) + 1); return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i); };

 // ---- crop ----
 const RATIOS = Object.freeze({ free: 0, square: 1, wide: 16 / 9, own: -1 });
 const ratioOf = (name, picture) => (name === 'own' ? picture.width / picture.height : RATIOS[name] || 0);
 /** The largest box of this shape inside `box`, on its middle. */
 function shaped(box, ratio) {
  if (!(ratio > 0)) return { ...box };
  const width = Math.min(box.width, box.height * ratio), height = width / ratio;
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
 }
 /** Drag a side or a corner ('n','se',...), or the whole box ('move'), inside the picture; `ratio` keeps the shape. */
 function dragCrop(box, part, dx, dy, picture, ratio = 0, least = 8) {
  const W = picture.width, H = picture.height; least = Math.min(least, W, H);
  if (part === 'move') return { ...box, x: clamp(box.x + dx, 0, W - box.width), y: clamp(box.y + dy, 0, H - box.height) };
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  if (part.includes('w')) left = clamp(left + dx, 0, right - least);
  if (part.includes('e')) right = clamp(right + dx, left + least, W);
  if (part.includes('n')) top = clamp(top + dy, 0, bottom - least);
  if (part.includes('s')) bottom = clamp(bottom + dy, top + least, H);
  if (ratio > 0) {
   let width = right - left, height = bottom - top;
   const byWidth = part.length === 2 ? width / ratio >= height : part === 'e' || part === 'w';
   if (byWidth) height = width / ratio; else width = height * ratio;
   const midX = (box.x * 2 + box.width) / 2, midY = (box.y * 2 + box.height) / 2, west = part.includes('w'), north = part.includes('n'), sideX = west || part.includes('e'), sideY = north || part.includes('s');
   const roomX = !sideX ? 2 * Math.min(midX, W - midX) : west ? right : W - left, roomY = !sideY ? 2 * Math.min(midY, H - midY) : north ? bottom : H - top;
   const k = Math.min(1, roomX / width, roomY / height); width *= k; height *= k;
   if (!sideX) { left = midX - width / 2; right = midX + width / 2; } else if (west) left = right - width; else right = left + width;
   if (!sideY) { top = midY - height / 2; bottom = midY + height / 2; } else if (north) top = bottom - height; else bottom = top + height;
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
 }
 /** Whole pixels, inside the picture. */
 function wholeBox(box, picture) {
  const x = clamp(Math.round(box.x), 0, picture.width - 1), y = clamp(Math.round(box.y), 0, picture.height - 1);
  return { x, y, width: clamp(Math.round(box.x + box.width) - x, 1, picture.width - x), height: clamp(Math.round(box.y + box.height) - y, 1, picture.height - y) };
 }
 /** The new size asked for: `side` ('width' | 'height' | 'percent') was given `value`; `linked` keeps the shape. Whole pixels, never past what one picture may hold. */
 function sizeFor(from, current, side, value, linked = true) {
  const number = Number(value); if (!Number.isFinite(number) || number <= 0) return null;
  let { width, height } = current;
  if (side === 'percent') { width = from.width * number / 100; height = from.height * number / 100; }
  else if (side === 'width') { width = number; if (linked) height = number * from.height / from.width; }
  else { height = number; if (linked) width = number * from.width / from.height; }
  const k = Math.min(1, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
 }

 // ---- what is drawn ----
 const at = n => Math.round(n * 100) / 100;
 /** A drawn line as one smooth path: through the middles of its points, so a quick hand gives no corners. */
 function linePath(points) {
  if (!points.length) return '';
  const [first] = points; if (points.length === 1) return `M${at(first.x)} ${at(first.y)}h.01`;
  let d = `M${at(first.x)} ${at(first.y)}`;
  for (let i = 1; i < points.length - 1; i++) { const p = points[i], next = points[i + 1]; d += `Q${at(p.x)} ${at(p.y)} ${at((p.x + next.x) / 2)} ${at((p.y + next.y) / 2)}`; }
  const last = points[points.length - 1]; return d + `L${at(last.x)} ${at(last.y)}`;
 }
 /** Shift held: a line is kept level, upright or at 45 degrees, a box square. */
 function straight(from, to, kind) {
  const dx = to.x - from.x, dy = to.y - from.y;
  if (kind === 'box' || kind === 'blur') { const side = Math.max(Math.abs(dx), Math.abs(dy)); return { x: from.x + (dx < 0 ? -side : side), y: from.y + (dy < 0 ? -side : side) }; }
  const length = Math.hypot(dx, dy), turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: from.x + Math.cos(turn) * length, y: from.y + Math.sin(turn) * length };
 }
 /** The arrow: its line, and its head as two strokes of the same line. */
 function arrowPath(from, to, width) {
  const length = Math.hypot(to.x - from.x, to.y - from.y); if (length < .5) return `M${at(from.x)} ${at(from.y)}h.01`;
  const turn = Math.atan2(to.y - from.y, to.x - from.x), head = Math.min(length * .6, width * 5.2 + 6), wing = a => `${at(to.x - Math.cos(turn + a) * head)} ${at(to.y - Math.sin(turn + a) * head)}`;
  return `M${at(from.x)} ${at(from.y)}L${at(to.x)} ${at(to.y)}M${wing(.56)}L${at(to.x)} ${at(to.y)}L${wing(-.56)}`;
 }
 const boxOf = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
 function boxPath(box, width) {
  const r = Math.min(width * 1.1, box.width / 2, box.height / 2), { x, y, width: w, height: h } = box;
  return `M${at(x + r)} ${at(y)}H${at(x + w - r)}Q${at(x + w)} ${at(y)} ${at(x + w)} ${at(y + r)}V${at(y + h - r)}Q${at(x + w)} ${at(y + h)} ${at(x + w - r)} ${at(y + h)}H${at(x + r)}Q${at(x)} ${at(y + h)} ${at(x)} ${at(y + h - r)}V${at(y + r)}Q${at(x)} ${at(y)} ${at(x + r)} ${at(y)}Z`;
 }
 function pathOf(mark) {
  if (mark.kind === 'pen' || mark.kind === 'marker') return linePath(mark.points);
  if (mark.kind === 'arrow') return arrowPath(mark.from, mark.to, mark.width);
  if (mark.kind === 'box') return boxPath(mark.box, mark.width);
  return '';
 }
 // A hidden part. Anything taken from inside it can be worked back: a code of six digits has a million pictures, and only the right one gives the same averages. So nothing at all is taken from inside. The part gets
 // the colours that stay visible right around it (behind text that is the paper), drawn inwards, and a soft cloud that is made up. Whatever was written there, the picture is the same.
 const LOOK_AT = 24;   // points looked at along each side of a piece of the surroundings
 /** The cloud's cells for a part; `dense`: picture pixels per page point. */
 function hiddenGrid(box, dense = 1) {
  const cell = Math.max(14 * dense, Math.min(box.width, box.height) / 7, Math.max(box.width, box.height) / 64);
  return { across: clamp(Math.round(box.width / cell), 2, 64), down: clamp(Math.round(box.height / cell), 2, 64) };
 }
 /** The pieces right around a part that are looked at. `apart`: how far off they start, so that not even a pixel that was made from both sides of the edge is among them. */
 function aroundOf(box, dense = 1, apart = 1) {
  const block = Math.max(48 * dense, Math.min(box.width, box.height) / 4), deep = 8 * dense, across = clamp(Math.round(box.width / block), 1, 32), down = clamp(Math.round(box.height / block), 1, 32), pieces = [];
  const { x, y, width, height } = box, w = width / across, h = height / down;
  for (let i = 0; i < across; i++) for (const top of [y - apart - deep, y + height + apart]) pieces.push({ x: x + i * w, y: top, width: w, height: deep });
  for (let i = 0; i < down; i++) for (const left of [x - apart - deep, x + width + apart]) pieces.push({ x: left, y: y + i * h, width: deep, height: h });
  return pieces;
 }
 /** The colour most of a piece's points have: first the crowd (a few near shades together), then the very colour most of the crowd has. null: too little of it can be seen. */
 function groundOf(data, width, left, size, seen) {
  const crowds = new Map(), shades = new Map(), most = map => { let best = 0, n = -1; for (const [key, count] of map) if (count > n || count === n && key < best) { best = key; n = count; } return best; }; let points = 0;
  const each = use => { for (let y = 0; y < size; y++) for (let x = left; x < left + size; x++) { const p = (y * width + x) * 4; if (data[p + 3] === 255 && seen(x - left, y)) use(data[p], data[p + 1], data[p + 2]); } }, crowdOf = (r, g, b) => (r >> 5) << 6 | (g >> 5) << 3 | b >> 5;
  each((r, g, b) => { const key = crowdOf(r, g, b); points++; crowds.set(key, (crowds.get(key) || 0) + 1); }); if (points < size * size / 8) return null;
  const crowd = most(crowds); each((r, g, b) => { if (crowdOf(r, g, b) !== crowd) return; const key = r << 16 | g << 8 | b; shades.set(key, (shades.get(key) || 0) + 1); });
  const shade = most(shades); return [shade >> 16 & 255, shade >> 8 & 255, shade & 255];
 }
 const chance = (x, y, seed) => { let n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(seed | 0, 1274126177) | 0; n = Math.imul(n ^ n >>> 13, 1274126177); return ((n ^ n >>> 16) >>> 0) / 4294967296; };
 /** The hidden part's own few pixels (`across` x `down`, RGBA). `data`: the `pieces` around it side by side, LOOK_AT x LOOK_AT points each, see-through where the picture ends. `others`: the other hidden parts, which
  *  are not looked at either (what lies there is gone from the picture too). `seed` only shapes the cloud. */
 function hiddenPixels(data, pieces, box, { across, down }, { seed = 1, others = [], apart = 0 } = {}) {
  const wide = pieces.length * LOOK_AT, out = new Uint8ClampedArray(across * down * 4), known = [];
  pieces.forEach((piece, i) => {
   const seen = (x, y) => { const px = piece.x + (x + .5) * piece.width / LOOK_AT, py = piece.y + (y + .5) * piece.height / LOOK_AT; return !others.some(part => px > part.x - apart && px < part.x + part.width + apart && py > part.y - apart && py < part.y + part.height + apart); };
   const colour = groundOf(data, wide, i * LOOK_AT, LOOK_AT, seen); if (colour) known.push({ colour, x: piece.x + piece.width / 2, y: piece.y + piece.height / 2 });
  });
  const soft = (Math.min(box.width, box.height) / 6) ** 2;
  for (let y = 0; y < down; y++) for (let x = 0; x < across; x++) {
   const px = box.x + (x + .5) / across * box.width, py = box.y + (y + .5) / down * box.height, ground = [0, 0, 0]; let all = 0;
   for (const { colour, x: kx, y: ky } of known) { const near = 1 / ((px - kx) ** 2 + (py - ky) ** 2 + soft) ** 1.5; all += near; for (let k = 0; k < 3; k++) ground[k] += colour[k] * near; }
   for (let k = 0; k < 3; k++) ground[k] = all ? ground[k] / all : 150;   // nothing around it can be seen: plain gray
   const ink = light(...ground) > 118 ? 0 : 255, much = .07 + .24 * chance(x, y, seed), o = (y * across + x) * 4; for (let k = 0; k < 3; k++) out[o + k] = lerp(ground[k], ink, much); out[o + 3] = 255;
  }
  return out;
 }

 // ---- colour ----
 const hex = (r, g, b) => '#' + [r, g, b].map(n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
 const light = (r, g, b) => (r * 299 + g * 587 + b * 114) / 1000;
 const rgbOf = color => { const n = parseInt(String(color).slice(1), 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };

 // ---- the way in and out ----
 /** y of cubic-bezier(x1,0,x2,1) at time x: the same shape played forwards and backwards. */
 function ease(x, x1 = .45, x2 = .4) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  let low = 0, high = 1, t = x;
  for (let i = 0; i < 24; i++) { const v = 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t; if (Math.abs(v - x) < 1e-5) break; if (v < x) low = t; else high = t; t = (low + high) / 2; }
  return 3 * (1 - t) * t * t + t * t * t;
 }
 const MOVE_MS = 270, SPEED = Object.freeze({ premium: 1.7, fast: .6, off: 0 });
 const moveMs = speed => Math.round(MOVE_MS * (SPEED[speed] ?? 1.7));
 const rectAt = (a, b, p) => ({ x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), width: lerp(a.width, b.width, p), height: lerp(a.height, b.height, p) });
 // A camera says how the picture lies on the page: `rect` what shows of it, `x`,`y` where its own top left corner is, `kx`,`ky` page points per picture pixel, `r` the corner.
 const cameraAt = (a, b, p) => ({ rect: rectAt(a.rect, b.rect, p), x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), kx: lerp(a.kx, b.kx, p), ky: lerp(a.ky, b.ky, p), r: lerp(a.r, b.r, p) });
 /** The one element's look for a camera: `size` is the picture in pixels, `dense` its pixels per point (the element is laid out at the picture's own size in points). */
 function cameraStyle(camera, size, dense = 1) {
  const { rect, x, y } = camera, sx = camera.kx * dense, sy = camera.ky * dense, w = size.width / dense, h = size.height / dense, px = n => Math.max(0, n).toFixed(3) + 'px';
  return { transform: `translate(${x.toFixed(3)}px,${y.toFixed(3)}px) scale(${sx.toFixed(6)},${sy.toFixed(6)})`,
   clipPath: `inset(${px((rect.y - y) / sy)} ${px(w - (rect.x + rect.width - x) / sx)} ${px(h - (rect.y + rect.height - y) / sy)} ${px((rect.x - x) / sx)} round ${px(camera.r / sx)} / ${px(camera.r / sy)})` };
 }
 /** The camera of the notice's small picture: `part` (the crop) fills the square `thumb` with its short side, from its top, on its middle, as the notice cuts it. */
 function thumbCamera(thumb, part, corner = 4) {
  const k = Math.max(thumb.width / part.width, thumb.height / part.height);
  return { rect: { ...thumb }, x: thumb.x + (thumb.width - part.width * k) / 2 - part.x * k, y: thumb.y - part.y * k, kx: k, ky: k, r: corner };
 }
 /** The plate at `p` (0 to 1, the curve already in it) of the picture's way from camera `a` to `b`: it lies around the picture, its edges growing out from behind it. The rows of keys ride on it and come late. */
 function plateAt(a, b, plate, corner, p) {
  const r0 = rectAt(a.rect, b.rect, p), left = b.rect.x - plate.x, up = b.rect.y - plate.y, g = { x: r0.x - left * p, y: r0.y - up * p, width: r0.width + (plate.width - b.rect.width) * p, height: r0.height + (plate.height - b.rect.height) * p };
  const gx = g.width / plate.width, gy = g.height / plate.height, r = lerp(a.r, corner, p);
  return { transform: `translate(${(g.x - plate.x).toFixed(3)}px,${(g.y - plate.y).toFixed(3)}px) scale(${gx.toFixed(6)},${gy.toFixed(6)})`, borderRadius: `${(r / gx).toFixed(2)}px / ${(r / gy).toFixed(2)}px`, opacity: clamp(p * 8, 0, 1), rows: clamp((p - .55) / .45, 0, 1) };
 }

 // ---- PNG, a band of rows at a time ----
 const CRC = (() => { const table = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } return table; })();
 const crc = (bytes, seed = 0xffffffff) => { let c = seed; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return c >>> 0; };
 const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
 /** The picture's size and its packed pieces, or null when it is not a plain 8-bit colour PNG (the browser's own decoder takes it then). */
 function openPng(bytes) {
  if (bytes.length < 45 || SIGNATURE.some((n, i) => bytes[i] !== n)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), pieces = []; let head = null;
  for (let p = 8; p + 12 <= bytes.length;) {
   const length = view.getUint32(p), type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]), from = p + 8;
   if (from + length + 4 > bytes.length) return null;
   if (type === 'IHDR') head = { width: view.getUint32(from), height: view.getUint32(from + 4), depth: bytes[from + 8], colour: bytes[from + 9], laced: bytes[from + 12] };
   else if (type === 'IDAT') pieces.push(bytes.subarray(from, from + length)); else if (type === 'IEND') break;
   p = from + length + 4;
  }
  if (!head || head.depth !== 8 || head.laced || (head.colour !== 6 && head.colour !== 2) || !head.width || !head.height || !pieces.length) return null;
  return { width: head.width, height: head.height, channels: head.colour === 6 ? 4 : 3, pieces };
 }
 function unfilter(kind, row, above, step) {
  const n = row.length;
  if (kind === 1) for (let i = step; i < n; i++) row[i] += row[i - step];
  else if (kind === 2) for (let i = 0; i < n; i++) row[i] += above[i];
  else if (kind === 3) for (let i = 0; i < n; i++) row[i] += ((i >= step ? row[i - step] : 0) + above[i]) >> 1;
  else if (kind === 4) for (let i = 0; i < n; i++) { const a = i >= step ? row[i - step] : 0, b = above[i], c = i >= step ? above[i - step] : 0, p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
 }
 /** Rows from the top, `rows` at a time: yields {y, height, data} (RGBA). Only one band is unpacked at once. */
 async function* pngBands(png, rows = 512) {
  const { width, height, channels, pieces } = png, line = width * channels; let next = 0;
  const packed = new ReadableStream({ pull(control) { if (next < pieces.length) control.enqueue(pieces[next++]); else control.close(); } }, { highWaterMark: 1 });
  const reader = packed.pipeThrough(new DecompressionStream('deflate')).getReader();
  let chunk = null, used = 0; const above = new Uint8Array(line), row = new Uint8Array(line);
  const fill = async target => { let have = 0; while (have < target.length) { if (!chunk || used === chunk.length) { const got = await reader.read(); if (got.done) return false; chunk = got.value; used = 0; } const n = Math.min(target.length - have, chunk.length - used); target.set(chunk.subarray(used, used + n), have); have += n; used += n; } return true; };
  const kind = new Uint8Array(1);
  try {
   for (let y = 0; y < height; y += rows) {
    const count = Math.min(rows, height - y), data = new Uint8ClampedArray(width * count * 4);
    for (let r = 0; r < count; r++) {
     if (!await fill(kind) || !await fill(row)) throw new Error('The picture ends too soon.');
     if (kind[0]) unfilter(kind[0], row, above, channels); above.set(row);
     if (channels === 4) data.set(row, r * line); else for (let i = 0, o = r * width * 4; i < line; i += 3, o += 4) { data[o] = row[i]; data[o + 1] = row[i + 1]; data[o + 2] = row[i + 2]; data[o + 3] = 255; }
    }
    yield { y, height: count, data };
   }
  } finally { await reader.cancel().catch(() => {}); }
 }
 /** The bands of a picture `width` x `height` at another size, row by row (each new pixel is the average of what it covers): only a few rows are held. */
 async function* resizedBands(bands, width, height, toWidth, toHeight, rows = 256) {
  const sx = width / toWidth, sy = height / toHeight, wide = toWidth * 4, sum = new Float64Array(wide), line = new Float64Array(wide); let y = 0, outY = 0, held = 0, out = null, filled = 0;
  const flush = function* (last) { if (out && (filled === out.height || last && filled)) { yield { height: filled, data: out.data.subarray(0, filled * wide) }; out = null; filled = 0; } };
  for await (const band of bands) for (let r = 0; r < band.height; r++, y++) {
   const from = r * width * 4;
   for (let x = 0; x < toWidth; x++) { const a = x * sx, b = a + sx; let R = 0, G = 0, B = 0, A = 0; for (let i = Math.floor(a); i < b && i < width; i++) { const w = Math.min(b, i + 1) - Math.max(a, i), p = from + i * 4; R += band.data[p] * w; G += band.data[p + 1] * w; B += band.data[p + 2] * w; A += band.data[p + 3] * w; } const o = x * 4; line[o] = R / sx; line[o + 1] = G / sx; line[o + 2] = B / sx; line[o + 3] = A / sx; }
   let top = y; const bottom = y + 1;
   while (outY < toHeight && top < bottom - 1e-9) {
    const end = outY === toHeight - 1 ? height : (outY + 1) * sy, w = Math.min(bottom, end) - top; for (let i = 0; i < wide; i++) sum[i] += line[i] * w; held += w; top += w;
    if (end - top <= 1e-9) { out ||= { height: Math.min(rows, toHeight - outY), data: new Uint8ClampedArray(Math.min(rows, toHeight - outY) * wide) }; for (let i = 0; i < wide; i++) { out.data[filled * wide + i] = sum[i] / held; sum[i] = 0; } held = 0; filled++; outY++; yield* flush(false); }
   }
  }
  yield* flush(true);
 }
 /** A PNG of `bands` ({height, data: RGBA rows}) written as they come. */
 async function writePng(width, height, bands) {
  const parts = [], piece = (type, data) => {
   const head = new Uint8Array(8), tail = new Uint8Array(4); new DataView(head.buffer).setUint32(0, data.length); for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
   new DataView(tail.buffer).setUint32(0, (crc(data, crc(head.subarray(4))) ^ 0xffffffff) >>> 0); parts.push(head, data, tail);
  };
  const first = new Uint8Array(13), sizes = new DataView(first.buffer); sizes.setUint32(0, width); sizes.setUint32(4, height); first[8] = 8; first[9] = 6;
  parts.push(new Uint8Array(SIGNATURE)); piece('IHDR', first);
  const pack = new CompressionStream('deflate'), writer = pack.writable.getWriter(), reader = pack.readable.getReader();
  const drained = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; piece('IDAT', value); } })();
  const line = width * 4; let total = 0;
  for await (const band of bands) {
   const out = new Uint8Array(band.height * (line + 1));
   for (let r = 0; r < band.height; r++) out.set(band.data.subarray(r * line, (r + 1) * line), r * (line + 1) + 1);
   total += band.height; await writer.write(out);
  }
  if (total !== height) throw new Error('The picture has ' + total + ' rows, not ' + height + '.');
  await writer.close(); await drained; piece('IEND', new Uint8Array(0));
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
 }

 return { clamp, lerp, BAND, VIEW_PIXELS, MAX_PIXELS, MAX_SIDE, isLarge, viewScale, fit, zoomRange, zoomStep, bandsAt, RATIOS, ratioOf, shaped, dragCrop, wholeBox, sizeFor, linePath, straight, arrowPath, boxOf, boxPath, pathOf, LOOK_AT, hiddenGrid, aroundOf, hiddenPixels, hex, light, rgbOf, ease, moveMs, rectAt, cameraAt, cameraStyle, thumbCamera, plateAt, openPng, pngBands, resizedBands, writePng };
});
