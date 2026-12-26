'use strict';
// The start-up screen in the theme's tint (the art lead's THEME-DESIGN-STUDY-2, 1b). With a theme on, the first frame a start shows (the splash, before the interface draws)
// is the theme's own frame colour, so the window opens already in its place and nothing steps from Acira's colour to the theme's. The splash comes before the stored
// settings are read, so main keeps ONE small record beside them, written whenever the look changes: the frame colour the interface paints in Dark and in Light (main
// computes it with the interface's own tokens), and the appearance; with no theme on there is no record, and the splash is Acira's own. Colour only: no picture, no font.
const fs = require('node:fs'), path = require('node:path');
const FILE = 'startup-tint.json', COLOUR = /^#[0-9a-f]{6}$/i, LOOKS = ['dark', 'light', 'system'];

/** Where the interface's painted frame is read (window points): the top left, in the top bar's row, where the window's first frame is seen. */
const FRAME_POINT = Object.freeze({x: 6, y: 14});
/** The colour one captured pixel holds, or null when it is not opaque (a glass frame shows what is behind the window: no flat colour can stand for it). BGRA. */
function paintedHex(image) {
  try { const b = image && !image.isEmpty() ? image.toBitmap() : null; if (!b || b.length < 4 || b[3] !== 255) return null; return '#' + [b[2], b[1], b[0]].map(v => v.toString(16).padStart(2, '0')).join(''); } catch { return null; }
}
/** How far, per channel, a painted pixel may be from the token and still be the frame (the team's guard; the real offset measured is about 10 levels). */
const NEAR = 24;
const rgbOf = hex => [1, 3, 5].map(i => parseInt(String(hex).slice(i, i + 2), 16));
function nearToken(hex, token) { if (!COLOUR.test(String(token))) return false; const a = rgbOf(hex), b = rgbOf(token); return a.every((v, i) => Math.abs(v - b[i]) <= NEAR); }
/** `dir`: the profile's data folder. write(null) removes the record. Writes only when the record changes, through a temporary file (a start never reads half of one).
 *  `painted(look, hex)`: what the interface really painted at FRAME_POINT in that appearance (the frame field, the top bar and its veil together: a few levels from the
 *  token), kept over the token for that appearance while the same theme stays on, so a start shows the colour its first frame paints. */
function createStartupTint({dir}) {
  let last = null, seen = {key: '', dark: null, light: null}, current = null;
  return {
    // taken only when it is near that appearance's token (the frame field and its veil sit about 10 levels from it): a pixel further off is not the frame (a page, a menu or a
    // tooltip at that point, a layout with no top bar), and is ignored, so what was kept before stays
    painted(look, hex) { if (!current || !COLOUR.test(String(hex)) || (look !== 'dark' && look !== 'light') || !nearToken(hex, current[look])) return; seen[look] = hex.toLowerCase(); this.write(current); },
    write(record) {
      current = record || null;
      if (record) { const key = record.key || ''; if (key !== seen.key) seen = {key, dark: null, light: null}; record = {...record, dark: seen.dark || record.dark, light: seen.light || record.light}; }
      const ok = record && COLOUR.test(record.dark) && COLOUR.test(record.light) && LOOKS.includes(record.appearance);
      const text = ok ? JSON.stringify({dark: record.dark, light: record.light, appearance: record.appearance, ...(typeof record.template === 'string' ? {template: record.template} : {})}) : '';
      if (text === last) return; last = text;
      const file = path.join(dir, FILE);
      try { if (!text) { fs.rmSync(file, {force: true}); return; } fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); } catch { /* the next start shows Acira's own */ }
    },
  };
}
/** The colour a start shows, or null (no theme on, or a record that is not exactly ours). `systemDark`: the OS is dark now. `known(name)`, when given (main): this build has that
 *  theme; a record that names none it has (a theme taken out of the shop, another build's, or a record written before it carried the name) is no tint: Acira's own. */
function readStartupTint(dir, systemDark, known) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
    if (!r || typeof r !== 'object' || Array.isArray(r) || !LOOKS.includes(r.appearance)) return null;
    if (known && !(typeof r.template === 'string' && known(r.template))) return null;
    const c = r.appearance === 'dark' || (r.appearance === 'system' && systemDark) ? r.dark : r.light;
    return typeof c === 'string' && COLOUR.test(c) ? c.toLowerCase() : null;
  } catch { return null; }
}
/** The caption buttons' colour on that ground (Windows draws them on the splash's own colour): dark on a light tint, white on a dark one. */
function inkOn(hex) {
  const lin = c => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }, n = parseInt(String(hex).slice(1, 7), 16);
  return 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255) > 0.4 ? '#1a1a1c' : '#ffffff';
}
module.exports = {createStartupTint, readStartupTint, inkOn, paintedHex, nearToken, NEAR, FRAME_POINT, FILE};
