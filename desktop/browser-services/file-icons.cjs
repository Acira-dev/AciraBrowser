'use strict';
// A finished download's own icon, as the system draws it, for the Downloads page and the downloads pop-up: on macOS and
// Windows the file's thumbnail as Finder and Explorer show it (Quick Look, the shell's thumbnail: a photo's own picture,
// a PDF's first page, the type's document icon for the rest), else Electron's app.getFileIcon (the icon theme's on Linux).
// 64px (the page's 32px tile at 2x), kept per file, so a list that refreshes reads nothing again.
// A file still downloading, moved or deleted has none: the interface keeps its own line glyph for it.
const fs = require('node:fs');

/** The page draws the icon at 32px; 64 keeps it sharp at 200 %. */
const SIDE = 64;
/** An icon crosses the IPC boundary as a small PNG data URL and nothing else. */
const MAX_URL = 128 * 1024;
const PNG_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
/** At most this many files are asked about in one request, and this many answers are kept. */
const MAX_ASK = 64;
const MAX_KEPT = 300;

const validIconUrl = (value) => typeof value === 'string' && value.length <= MAX_URL && PNG_URL.test(value);

/**
 *  - app: Electron's app (getFileIcon)
 *  - thumbnail, stat: replaceable for tests
 */
function createFileIcons({
  app,
  platform = process.platform,
  // macOS (Quick Look) and Windows (the shell) draw a file's thumbnail; Linux has none, and the icon is used there.
  thumbnail = platform === 'darwin' || platform === 'win32' ? (file) => require('electron').nativeImage.createThumbnailFromPath(file, { width: SIDE, height: SIDE }) : null,
  stat = (file) => fs.promises.stat(file).then((info) => (info.isFile() || (platform === 'darwin' && info.isDirectory()) ? { key: `${info.size}:${Math.round(info.mtimeMs)}` } : null), () => null),
} = {}) {
  const kept = new Map();
  const supported = typeof app?.getFileIcon === 'function' || !!thumbnail;
  // macOS hands back an image with every size Finder has; 'normal' is the 32pt one, which holds its 64px drawing. Windows'
  // 'large' is 32px (48 on some systems), Linux's icon theme 'large' is 48px.
  const size = platform === 'darwin' ? 'normal' : 'large';

  function dataUrl(image) {
    if (!image || image.isEmpty?.()) return null;
    let shown = image;
    try {
      const { width, height } = image.getSize();
      const side = Math.max(width, height);
      // macOS: draw from the 2x representation when the image carries one.
      const big = platform === 'darwin' && side && side < SIDE && image.getScaleFactors?.().includes(2) ? image.toPNG({ scaleFactor: 2 }) : null;
      if (big) {
        const url = 'data:image/png;base64,' + big.toString('base64');
        if (validIconUrl(url)) return url;
      }
      if (side > SIDE) shown = image.resize({ width: Math.max(1, Math.round((width * SIDE) / side)), height: Math.max(1, Math.round((height * SIDE) / side)), quality: 'best' });
    } catch {}
    const url = shown.toDataURL();
    return validIconUrl(url) ? url : null;
  }

  async function iconOf(file) {
    if (!supported || typeof file !== 'string' || !file) return null;
    const info = await stat(file);
    if (!info) return null;
    const key = `${file}\0${info.key}`;
    if (kept.has(key)) return kept.get(key);
    const fromIcon = () => (typeof app?.getFileIcon === 'function' ? Promise.resolve().then(() => app.getFileIcon(file, { size })).then(dataUrl, () => null) : null);
    const reading = (thumbnail ? Promise.resolve().then(() => thumbnail(file)).then(dataUrl, () => null) : Promise.resolve(null)).then((url) => url || fromIcon());
    kept.set(key, reading);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
    const url = await reading;
    kept.set(key, url);
    return url;
  }

  /** Icons for these records (only finished ones whose file is still there), keyed by record id. */
  async function icons(records) {
    const out = {};
    const ask = (Array.isArray(records) ? records : []).filter((record) => record && record.status === 'Ready' && typeof record.path === 'string').slice(0, MAX_ASK);
    await Promise.all(ask.map(async (record) => { const url = await iconOf(record.path); if (url) out[record.id] = url; }));
    return out;
  }

  return { icons, iconOf };
}

/** Keeps only well-formed icons for the ids asked about; anything else is dropped. */
function sanitizeFileIcons(value, ids) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const id of ids || []) if (typeof id === 'string' && Object.hasOwn(value, id) && validIconUrl(value[id])) out[id] = value[id];
  return out;
}

module.exports = { createFileIcons, sanitizeFileIcons, validIconUrl, SIDE, MAX_ASK };
