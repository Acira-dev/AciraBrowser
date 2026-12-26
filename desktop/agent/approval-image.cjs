'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The highlighted screenshot of an approval as an image, for remote channels (Telegram / Discord) whose person opted in: the recorded frame of the run (decrypted by the caller's `readFrame`),
// with a red frame drawn around ApprovalRequest.box (which is in FRAME pixel space, the same space the panel draws it in). Done on the raw bitmap, so there is no image library: Electron's
// nativeImage decodes the JPEG, we paint four bars into the BGRA bytes, nativeImage encodes it again. Pure and testable with a fake nativeImage (tests/agent-shell/integrations-shell.test.cjs).

const MAX_WIDTH = 1280;

/** Paints a hollow rectangle (BGRA, little-endian) into `buf` in place. `box` is clamped to the image; returns false when nothing was drawn. */
function drawBox(buf, width, height, box, opts = {}) {
  if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) return false;
  // HL1: the same test as the panel's picture (approvals/Frame boxStyle): a box that does not fit THIS picture (a CSS-pixel rect, or the box of a picture of another size) is not drawn, never clamped to fit
  if (box.width <= 0 || box.height <= 0 || box.x < -2 || box.y < -2 || box.x + box.width > width + 2 || box.y + box.height > height + 2) return false;
  const thickness = Math.max(2, Math.round(opts.thickness || Math.max(3, width / 300)));
  const pixel = opts.bgra || [0x3b, 0x3b, 0xe0, 0xff]; // B, G, R, A: a clear red
  const x0 = Math.max(0, Math.floor(box.x) - thickness), y0 = Math.max(0, Math.floor(box.y) - thickness);
  const x1 = Math.min(width, Math.ceil(box.x + box.width) + thickness), y1 = Math.min(height, Math.ceil(box.y + box.height) + thickness);
  if (x1 <= x0 || y1 <= y0 || box.width <= 0 || box.height <= 0) return false;
  const paint = (x, y) => { const i = (y * width + x) * 4; buf[i] = pixel[0]; buf[i + 1] = pixel[1]; buf[i + 2] = pixel[2]; buf[i + 3] = pixel[3]; };
  for (let y = y0; y < y1; y++) {
    const edgeRow = y < y0 + thickness || y >= y1 - thickness;
    for (let x = x0; x < x1; x++) if (edgeRow || x < x0 + thickness || x >= x1 - thickness) paint(x, y);
  }
  return true;
}

/**
 * createApprovalImage({nativeImage, readFrame}) -> async (approval) => {bytes, mime, name} | undefined
 * `readFrame(runId, seq)` returns the JPEG bytes of that frame (decrypted) or undefined. Never throws: no frame, no image, no box = undefined (the text question goes out alone).
 */
function createApprovalImage({ nativeImage, readFrame, maxWidth = MAX_WIDTH, quality = 80 }) {
  // W-GAPS-C2: the phone card asks for a smaller picture (it travels through the relay); `renderApprovalImage(approval, {maxWidth, quality})` overrides per call
  return async function renderApprovalImage(approval, over = {}) {
    try {
      if (!nativeImage || typeof readFrame !== 'function' || !approval || !approval.runId || !Number.isInteger(approval.frameSeq)) return undefined;
      const jpeg = readFrame(String(approval.runId), approval.frameSeq);
      if (!jpeg || !jpeg.length) return undefined;
      let image = nativeImage.createFromBuffer(Buffer.from(jpeg));
      if (!image || image.isEmpty()) return undefined;
      const { width, height } = image.getSize();
      if (approval.box) {
        const bitmap = Buffer.from(image.toBitmap());
        if (bitmap.length >= width * height * 4 && drawBox(bitmap, width, height, approval.box)) image = nativeImage.createFromBitmap(bitmap, { width, height });
      }
      const limit = Number.isFinite(over.maxWidth) && over.maxWidth > 0 ? over.maxWidth : maxWidth;
      if (width > limit) image = image.resize({ width: limit });
      const out = image.toJPEG(Number.isFinite(over.quality) ? over.quality : quality);
      return out && out.length ? { bytes: new Uint8Array(out), mime: 'image/jpeg', name: 'approval.jpg' } : undefined;
    } catch {
      return undefined;
    }
  };
}

module.exports = { drawBox, createApprovalImage, MAX_WIDTH };
