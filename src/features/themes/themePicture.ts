import { feedbackCall } from '../../runtime/feedback';
import { saveCardPicture, type ShareResult } from '../memberCard/share';
import { faceReady } from '../../templates/faces';

/**
 * Save picture (8 Dec, the shop audit, SHOP-INTERACTION 3): after a Try, the details hold a real picture of the person's own window wearing the theme, and Save picture
 * writes it framed on the theme's plate as a PNG through the Founding card's own save path (memberCard/share.ts: main reads the bytes again and saves them through the
 * download engine). The share picture is your Acira, not ours. The window's picture is taken by main (desktop/theme-capture.cjs: the interface's own contents only) and
 * held here in memory only, as one Blob, until the details close; the framed picture is drawn only when Save picture is pressed.
 */
export async function captureWindow(): Promise<Blob | null> {
  try {
    const result = await feedbackCall({ type: 'feedback.theme-capture' });
    const data = result.ok === true ? result.data : undefined;
    return data instanceof Uint8Array && data.length ? new Blob([data as BlobPart], { type: 'image/png' }) : null;
  } catch { return null; }
}

/** The frame: the window's picture on the theme's world (its picture at its focal point, under a veil of its own tint), a hairline round the window, the Founding card's
 *  shadow, and the theme's name with Acira's under it. Sizes are shares of the picture's width, so a 2x window gives a 2x frame. */
export const FRAME = { margin: 0.06, radius: 0.008, foot: 0.05, veil: 0.42 } as const;
const load = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => { const img = new Image(); img.decoding = 'async'; img.onload = () => resolve(img); img.onerror = () => reject(new Error('no picture')); img.src = src; });

export async function framePicture(shot: Blob, world: string, focus: readonly [number, number], tint: string, title: string, theme = ''): Promise<Blob | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(shot);
    const w = bitmap.width, h = bitmap.height, m = Math.round(w * FRAME.margin), foot = Math.round(w * FRAME.foot), W = w + 2 * m, H = h + 2 * m + foot;
    const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    const c = canvas.getContext('2d'); if (!c) return null;
    c.fillStyle = tint; c.fillRect(0, 0, W, H);
    // the world, covering the whole frame at its focal point; then the theme's own tint over it, so the window reads first
    const img = await load(world).catch(() => null);
    if (img) {
      const k = Math.max(W / img.naturalWidth, H / img.naturalHeight), iw = img.naturalWidth * k, ih = img.naturalHeight * k;
      c.drawImage(img, Math.min(0, Math.max(W - iw, W / 2 - iw * focus[0])), Math.min(0, Math.max(H - ih, H / 2 - ih * focus[1])), iw, ih);
      c.globalAlpha = FRAME.veil; c.fillStyle = tint; c.fillRect(0, 0, W, H); c.globalAlpha = 1;
    }
    const r = Math.max(2, Math.round(w * FRAME.radius)), path = new Path2D(); path.roundRect(m, m, w, h, r);
    c.save(); c.shadowColor = 'rgba(0, 0, 0, .45)'; c.shadowBlur = Math.round(w * 0.03); c.shadowOffsetY = Math.round(w * 0.008); c.fillStyle = '#000'; c.fill(path); c.restore();
    c.save(); c.clip(path); c.drawImage(bitmap, m, m); c.restore();
    c.lineWidth = Math.max(1, w / 1200); c.strokeStyle = 'rgba(255, 255, 255, .14)'; c.stroke(path);
    // the name, quiet, on the foot: the theme's at the start, Acira's at the end
    const font = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'system-ui, sans-serif', size = Math.round(foot * 0.34), y = m + h + Math.round(m * 0.5) + Math.round(foot * 0.5);
    // the theme's name in its own face (THEME-DESIGN-STUDY-2, 1c), made ready before it is drawn; Acira's type for the rest
    c.textBaseline = 'middle'; c.fillStyle = 'rgba(255, 255, 255, .86)'; c.font = (await faceReady(theme, size)) || `500 ${size}px ${font}`; c.textAlign = 'start'; c.fillText(title, m, y);
    c.fillStyle = 'rgba(255, 255, 255, .56)'; c.font = `400 ${size}px ${font}`; c.textAlign = 'end'; c.fillText('Acira', W - m, y);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  } catch { return null; } finally { bitmap?.close(); }
}

/** Frames the window's picture and saves it (the Founding card's path). */
export async function saveThemePicture(shot: Blob, world: string, focus: readonly [number, number], tint: string, title: string, theme = ''): Promise<ShareResult> {
  const framed = await framePicture(shot, world, focus, tint, title, theme);
  return framed ? saveCardPicture(framed, `Acira ${title}.png`) : { ok: false, reason: 'failed' };
}
