'use strict';
// 14.9 (VAZZ, Windows, 9 Dec: "i can't save a simple image", on a WebGL picture at shaders.paper.design). The picture under a page right-click, read for
// "Save image as...", "Copy image", "Save video frame as..." and "Copy video frame" (desktop/browser-services/context-commands.cjs).
// Chromium's rules, from its source (156.0.8078.75; Acira's own menu draws them, so they are ported by hand):
//  - blink finds the picture with the page menu's penetrating image selection (core/page/context_menu_controller.cc GetContextMenuNodeWithImageContents):
//    the first canvas or picture in the stack under the point, through layers that are clear, have no contextmenu listener and are in the same frame;
//  - a canvas is saved from what it shows (LocalFrame::SaveImageAt: HTMLCanvasElement::ImageSourceURL, the front buffer, as a PNG data: address), a picture whose
//    data: address is too long to travel with the click is saved from its own address (the same call), both with the Save dialog asked, named "download.png";
//  - Copy image is the engine's copy at the point (LocalFrame::CopyImageAtViewportPoint, the clicked frame's own);
//  - a video frame (HTMLVideoElement::RequestSaveVideoFrame, kCopyVideoFrame) is the current frame at the video's own size, a PNG named videoframe_<ms>.png,
//    offered when the frame is readable and the video is not encrypted (render_view_context_menu.cc IsVideoFrameItemEnabled).
// Where Electron or the page falls short, Acira does it here:
//  - the engine's own save of a canvas is not reachable from Electron: the canvas is read by the page (toDataURL); a WebGL canvas whose drawing buffer is cleared
//    once shown (preserveDrawingBuffer false) is read right after the page draws its next frame; one that is not redrawn reads blank, and a canvas holding
//    another site's picture refuses to be read: both are then taken as they are shown on screen (that is the front buffer Chromium saves), at the canvas's own
//    size when all of it is in view;
//  - Electron's copyImageAt reaches only the top frame and the engine's copy is a plain hit test: a picture in a frame of its own or under a layer is copied by
//    Acira (its pixels on the clipboard), so Copy image does what the menu offered.
// Main-process code: plain ASCII.

const FIND_WAIT = 1500;          // ms: a page that does not answer in this time gets no answer (the row then says the picture could not be read)
const FRAME_WAIT = 400;          // ms: a canvas drawn every frame is read in the page's next frame; a page that draws no frame in this time reads blank
const READ_PIXELS = 16 * 1024 * 1024; // a canvas or video frame bigger than this (4096 x 4096) is taken as shown, not encoded by the page and checked here
const POINTS = 32;               // candidate places of a click inside nested frames, at most

const electronImage = () => require('electron').nativeImage;
const within = (promise, ms) => { let timer; return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(timer)), new Promise(resolve => { timer = setTimeout(resolve, ms, null); timer.unref?.(); })]); };

/** The script run in the clicked frame (a fixed text; the points and the wish are data). `points` are where the click may be in this frame's own viewport, in CSS px.
 *  It answers, for the first point that has one: {index, kind: 'canvas'|'image'|'video', top, box, view, size, src?, time?, read?} or null.
 *  want.kind: 'picture' (a canvas or picture: blink's rule above) or 'video'; want.read: 'canvas' (now), 'canvas-next' (right after the page draws its next frame), 'image', 'frame' or nothing. */
function pictureScript(points, want) {
  return `(${async function (points, want, limits) {
    const kindOf = e => e instanceof HTMLCanvasElement ? 'canvas' : e instanceof HTMLVideoElement ? 'video'
      : (e instanceof HTMLImageElement && (e.currentSrc || e.src)) || (e instanceof SVGImageElement && e.href && e.href.baseVal) || (e instanceof HTMLInputElement && e.type === 'image' && e.src) ? 'image' : null;
    // the stack under the point, looking into open shadow roots (blink's own hit test sees inside them; elementsFromPoint stops at the host)
    const stackAt = (x, y) => {
      const out = [];
      const add = (list, depth) => { for (const e of list) { if (depth < 4 && e.shadowRoot) add(e.shadowRoot.elementsFromPoint(x, y).filter(inner => inner.getRootNode() === e.shadowRoot), depth + 1); if (!out.includes(e)) out.push(e); } };
      add(document.elementsFromPoint(x, y), 0); return out;
    };
    // what a canvas holds, as a PNG data: address (main checks whether it is blank: a drawImage of a cleared WebGL canvas is not the same as its toDataURL); refused for another site's picture
    const canvasNow = c => { if (!c.width || !c.height) return { blank: true }; if (c.width * c.height > limits.pixels) return { big: true }; try { return { data: c.toDataURL('image/png') }; } catch (error) { return { refused: String(error && error.name || error) }; } };
    // a WebGL canvas whose drawing buffer is cleared once shown is read right after the page draws its next frame (the page's own frame callback was asked for before this one)
    const canvasNext = c => new Promise(resolve => { const timer = setTimeout(() => resolve({ blank: true }), limits.frame); requestAnimationFrame(() => { clearTimeout(timer); resolve(canvasNow(c)); }); });
    const drawn = (source, w, h) => { if (!w || !h) return { blank: true }; if (w * h > limits.pixels) return { big: true }; try { const k = document.createElement('canvas'); k.width = w; k.height = h; k.getContext('2d').drawImage(source, 0, 0, w, h); return { data: k.toDataURL('image/png') }; } catch (error) { return { refused: String(error && error.name || error) }; } };
    for (let index = 0; index < points.length; index++) {
      const { x, y } = points[index];
      if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) continue;
      const stack = stackAt(x, y), at = stack.findIndex(e => want.kind === 'video' ? e instanceof HTMLVideoElement : kindOf(e) && kindOf(e) !== 'video');
      if (at < 0) continue;
      const e = stack[at], kind = kindOf(e), r = e.getBoundingClientRect();
      const answer = { index, kind, top: at === 0, box: { x: r.left, y: r.top, width: r.width, height: r.height }, view: { width: innerWidth, height: innerHeight } };
      if (kind === 'canvas') answer.size = { width: e.width, height: e.height };
      if (kind === 'image') { answer.size = { width: e.naturalWidth || 0, height: e.naturalHeight || 0 }; const src = String(e.currentSrc || e.src || (e.href && e.href.baseVal) || ''); if (/^data:/i.test(src) && src.length <= limits.address) answer.src = src; }
      if (kind === 'video') { answer.size = { width: e.videoWidth, height: e.videoHeight }; answer.time = Math.max(0, Math.round(e.currentTime * 1000)); answer.encrypted = !!e.mediaKeys; answer.readable = e.readyState >= 2 && e.videoWidth > 0 && e.videoHeight > 0; }
      if (want.read === 'canvas' && kind === 'canvas') answer.read = canvasNow(e);
      if (want.read === 'canvas-next' && kind === 'canvas') answer.read = await canvasNext(e);
      if (want.read === 'image' && kind === 'image') answer.read = e.complete && e.naturalWidth ? drawn(e, e.naturalWidth, e.naturalHeight) : { blank: true };
      if (want.read === 'frame' && kind === 'video') answer.read = answer.encrypted ? { refused: 'encrypted' } : answer.readable ? drawn(e, e.videoWidth, e.videoHeight) : { blank: true };
      return answer;
    }
    return null;
  }})(${JSON.stringify(points)}, ${JSON.stringify(want)}, ${JSON.stringify({ pixels: READ_PIXELS, frame: FRAME_WAIT, address: 64 * 1024 * 1024 })})`;
}

// The frame elements of a page with the box of their content (where the frame's own viewport starts), in CSS px of that page's viewport.
const FRAME_BOXES = `[...document.querySelectorAll('iframe,frame,object,embed')].map(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e), x = r.left + e.clientLeft + (parseFloat(s.paddingLeft) || 0), y = r.top + e.clientTop + (parseFloat(s.paddingTop) || 0); return { x, y, width: e.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0), height: e.clientHeight - (parseFloat(s.paddingTop) || 0) - (parseFloat(s.paddingBottom) || 0) }; }).filter(b => b.width > 0 && b.height > 0)`;

/** Where the click may be in `frame`'s own viewport (CSS px), with where that viewport starts in the top frame's. The click's x and y are in the tab's view (DIP, the top
 *  frame's, also for a click in a frame of its own); the page zoom applies to every frame of the page. A frame inside another is placed by the frame elements of its parent that
 *  hold the point (a parent of another site cannot say which element is which frame: each one is a candidate, and the picture decides). */
async function framePoints(wc, frame, params) {
  const zoom = Number(typeof wc.getZoomFactor === 'function' ? wc.getZoomFactor() : 1) || 1, x = Number(params.x) / zoom, y = Number(params.y) / zoom;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { zoom, points: [] };
  if (!frame || frame === wc.mainFrame) return { zoom, points: [{ x, y, origin: { x: 0, y: 0 } }] };
  const chain = []; for (let at = frame; at && at !== wc.mainFrame; at = at.parent) chain.unshift(at);
  if (!chain.length || chain[0].parent !== wc.mainFrame) return { zoom, points: [] };
  let origins = [{ x: 0, y: 0 }];
  for (const child of chain) {
    const boxes = await within(child.parent.executeJavaScript(FRAME_BOXES, false).catch(() => null), FIND_WAIT);
    if (!Array.isArray(boxes)) return { zoom, points: [] };
    origins = origins.flatMap(o => boxes.filter(b => x >= o.x + b.x && y >= o.y + b.y && x < o.x + b.x + b.width && y < o.y + b.y + b.height).map(b => ({ x: o.x + b.x, y: o.y + b.y }))).slice(0, POINTS);
  }
  return { zoom, points: origins.map(origin => ({ x: x - origin.x, y: y - origin.y, origin })) };
}

/** The picture under this click in its own frame, read as `want` asks; null when the page did not answer or holds no picture there. */
async function find(wc, frame, params, want) {
  const target = frame || wc.mainFrame;
  if (!target || (typeof target.isDestroyed === 'function' && target.isDestroyed())) return null;
  const { zoom, points } = await framePoints(wc, frame, params);
  if (!points.length) return null;
  const answer = await within(target.executeJavaScript(pictureScript(points.map(({ x, y }) => ({ x, y })), want), true).catch(() => null), FIND_WAIT + FRAME_WAIT);
  if (!answer || typeof answer !== 'object' || !points[answer.index]) return null;
  return { ...answer, origin: points[answer.index].origin, zoom, frame: target };
}

/** The picture as it is shown in the tab: its part inside its frame's view and the tab's view, captured from the screen's own drawing at the screen's scale; at the picture's
 *  own size when all of it is in view (a canvas of 1544 x 869 shown in 772 x 434.5 at 2x is saved at 1544 x 869, as Chromium saves its front buffer); a picture shown smaller than its own
 *  size is not enlarged (that would only make up pixels). */
async function shown(wc, found) {
  const { box, view, origin, zoom } = found;
  let top = { width: view.width, height: view.height };
  if (found.frame !== wc.mainFrame) { const size = await within(wc.mainFrame.executeJavaScript('({width: innerWidth, height: innerHeight})', false).catch(() => null), FIND_WAIT); if (size) top = size; }
  const left = Math.max(box.x, 0) + origin.x, up = Math.max(box.y, 0) + origin.y;
  const right = Math.min(Math.min(box.x + box.width, view.width) + origin.x, top.width), down = Math.min(Math.min(box.y + box.height, view.height) + origin.y, top.height);
  const rect = { x: Math.round(left * zoom), y: Math.round(up * zoom), width: Math.round((right - left) * zoom), height: Math.round((down - up) * zoom) };
  if (rect.width < 1 || rect.height < 1) return null;
  let image = await wc.capturePage(rect);
  if (!image || image.isEmpty()) return null;
  const whole = box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5 && box.x + origin.x >= 0 && box.y + origin.y >= 0 && box.x + box.width + origin.x <= top.width + 0.5 && box.y + box.height + origin.y <= top.height + 0.5;
  const size = found.size, got = image.getSize();
  // at the picture's own size when all of it is in view, but never made up: a picture shown smaller than it is stays at the size it was drawn on screen
  if (whole && size && size.width > 0 && size.height > 0 && size.width <= got.width * 1.02 && size.height <= got.height * 1.02 && (got.width !== size.width || got.height !== size.height)) image = image.resize({ width: size.width, height: size.height, quality: 'best' });
  return image;
}

/** Is this PNG data: address clear in every pixel (what a WebGL canvas reads once its drawing buffer is cleared)? Undecodable counts as blank. */
function blankAddress(address, nativeImage) {
  const image = nativeImage.createFromDataURL(address);
  if (image.isEmpty()) return true;
  const bitmap = image.toBitmap();
  for (let i = 0; i < bitmap.length; i++) if (bitmap[i]) return false;
  return true;
}

/** The canvas under the click read by the page: at once, else right after the page's next frame; a read that is still blank is no read (it is then taken as shown). */
async function readCanvas(wc, frame, params, nativeImage) {
  const found = await find(wc, frame, params, { kind: 'picture', read: 'canvas' });
  if (!found || found.kind !== 'canvas' || !found.read?.data || !blankAddress(found.read.data, nativeImage)) return found;
  const next = await find(wc, frame, params, { kind: 'picture', read: 'canvas-next' });
  if (next && next.kind === 'canvas' && next.read?.data && !blankAddress(next.read.data, nativeImage)) return next;
  return { ...found, read: { blank: true } };
}

/** A PNG data: address of what a canvas shows, of a video's current frame (want.read 'frame'), or of a picture whose long data: address did not travel with the click; null when there is none. */
async function pictureAddress(wc, frame, params, { kind = 'canvas', nativeImage = electronImage() } = {}) {
  const found = kind === 'video' ? await find(wc, frame, params, { kind: 'video', read: 'frame' }) : await readCanvas(wc, frame, params, nativeImage);
  if (!found) return null;
  if (kind === 'video' && found.kind === 'video' && found.read?.refused === 'encrypted') return { refused: 'encrypted' };
  if (found.kind === 'image') return found.src ? { address: found.src } : null;
  if (found.read?.data) return { address: found.read.data, time: found.time };
  if (kind === 'video' && !found.readable) return null;
  const image = await shown(wc, found);
  return image ? { address: 'data:image/png;base64,' + image.toPNG().toString('base64'), time: found.time, shown: true } : null;
}

/** The picture under the click as an image for the clipboard, when the engine's own copy cannot reach it (a frame of its own, a layer over it). An <img> is read by the page, else
 *  fetched again by the tab's own session (its cookies and route; a PNG or JPEG), else taken as shown; a canvas or a video frame as for Save. */
async function pictureImage(wc, frame, params, { kind = 'picture', nativeImage = electronImage() } = {}) {
  const found = kind === 'video' ? await find(wc, frame, params, { kind: 'video', read: 'frame' }) : params.mediaType === 'canvas' ? await readCanvas(wc, frame, params, nativeImage) : await find(wc, frame, params, { kind: 'picture', read: 'image' });
  if (!found) return null;
  if (found.kind === 'video' && found.read?.refused === 'encrypted') return null;
  if (found.read?.data) { const image = nativeImage.createFromDataURL(found.read.data); if (!image.isEmpty()) return image; }
  if (found.kind === 'image') {
    const src = (() => { try { const url = new URL(String(params.srcURL || '')); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; } })();
    if (found.src) { const image = nativeImage.createFromDataURL(found.src); if (!image.isEmpty()) return image; }
    if (src) {
      try {
        const response = await within(wc.session.fetch(src, { credentials: 'include', redirect: 'follow' }), 8000);
        if (response && response.ok) { const bytes = Buffer.from(await response.arrayBuffer()); if (bytes.length <= 64 * 1024 * 1024) { const image = nativeImage.createFromBuffer(bytes); if (!image.isEmpty()) return image; } }
      } catch { /* taken as shown below */ }
    }
  }
  if (found.kind === 'video' && !found.readable) return null;
  return shown(wc, found);
}

/** Is the picture the topmost thing at the click in the top frame (so the engine's own copy, a plain hit test, reaches it)? null when the page did not say. */
async function topmost(wc, frame, params) {
  if (frame && frame !== wc.mainFrame) return false;
  const found = await find(wc, frame, params, { kind: params.mediaType === 'video' ? 'video' : 'picture' });
  return found ? found.top : null;
}

/** For the menu, before it opens: is this video's current frame readable and the video not encrypted (render_view_context_menu.cc IsVideoFrameItemEnabled)? Electron's click data has
 *  no such flag. null when the page did not say in `wait` ms. */
async function videoFrameFacts(wc, frame, params, wait = 250) {
  const found = await within(find(wc, frame, params, { kind: 'video' }), wait);
  return found && found.kind === 'video' ? { readable: !!found.readable, encrypted: !!found.encrypted, time: found.time } : null;
}

module.exports = { pictureScript, framePoints, find, shown, readCanvas, blankAddress, pictureAddress, pictureImage, topmost, videoFrameFacts, FRAME_BOXES, READ_PIXELS };
