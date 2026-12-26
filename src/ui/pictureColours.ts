import { useEffect, useSyncExternalStore } from 'react';
import type { BrowserAction, BrowserSnapshot, Settings } from '../runtime/types';
import { colourSourceOf, colourSourcePatch } from '../runtime/ownColours';
import { defaultAppearancePalette, palettePreference } from '../runtime/appearancePalettes';
import { readNewTabPreferences, selectedArtwork } from './newTabPreferences';
import { sampleColors } from './artColorSample';
import builtIn from './artColorTable.json';

/* FROM MY PICTURE (the founder, 24 Dec; runtime/ownColours.ts): the window takes the colours of the picture really showing on the New Tab: a painting, the daily one,
 * a photo from a collection, one of your own. Change the picture and the colours follow.
 * - Worked out ONCE per picture: the built-in paintings from the table made at build time (scripts/generate-art-colors.cjs), any other picture by one small
 *   sample (artColorSample.ts, 32 x 18) the first time it shows; kept by the picture's key, never per frame.
 * - Nothing about the picture leaves this computer. Collection photos are fetched by the main process, checked and served from this computer
 *   (desktop/artwork-remote.cjs), so the page reads its own copy and the sample needs no request. Only the colours are written, into the same fields as your
 *   own colours, so every painter takes them the same way; the look's transfer and sync carry the source, never the picture's colours (desktop/transfer/payload.cjs).
 * - The New Tab says which picture it shows (notePicture); a private window never does. Until a New Tab has shown one, the profile's chosen painting stands in. */
type Shown = { key: string; src: string } | null;
const STORE = 'acira-picture-shown:';
const listeners = new Set<() => void>();
const noted = new Map<string, Shown>();
const known = new Map<string, string[]>(Object.entries(builtIn.pictures).map(([src, entry]) => [src, entry.colors]));
const worked = new Map<string, Promise<string[]>>();

/** The New Tab's report: the picture it shows now, or null when the picture is turned off. */
export function notePicture(profile: string, shown: Shown): void {
  if (!profile) return;
  const before = noted.get(profile);
  if (before === shown || (before && shown && before.key === shown.key && before.src === shown.src)) return;
  noted.set(profile, shown);
  try { localStorage.setItem(STORE + profile, JSON.stringify(shown)); } catch { /* storage full or closed: this session still knows */ }
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
const cached = new Map<string, Shown>();
/** The picture the New Tab last showed for a profile (stable between reports, for useSyncExternalStore). */
export function shownPicture(profile: string): Shown {
  if (noted.has(profile)) return noted.get(profile)!;
  if (cached.has(profile)) return cached.get(profile)!;
  let value: Shown = null;
  try { const raw = localStorage.getItem(STORE + profile); if (raw) { const parsed = JSON.parse(raw) as Shown; if (parsed === null || (typeof parsed?.key === 'string' && typeof parsed.src === 'string')) value = parsed; } else throw new Error('none'); }
  catch {
    // no New Tab has said yet: the profile's chosen painting, if its picture is on
    try { const prefs = readNewTabPreferences(profile); if (prefs.modules.artwork !== false) { const art = selectedArtwork(prefs, profile); value = { key: art.id, src: art.src }; } } catch { value = null; }
  }
  cached.set(profile, value);
  return value;
}

/** '#rrggbb' from 'rgb(r g b)' / 'rgb(r, g, b)'. */
export const rgbToHex = (colour: string): string | null => {
  const parts = colour.match(/\d+(\.\d+)?/g);
  if (!parts || parts.length < 3) return /^#[0-9a-f]{6}$/i.test(colour) ? colour.toLowerCase() : null;
  return '#' + parts.slice(0, 3).map(n => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0')).join('');
};
/** A picture's colours (up to three, the strongest first): the table's for a built-in painting, else one sample, kept for the session. */
export function pictureColours(src: string): Promise<string[]> {
  const listed = known.get(src);
  if (listed) return Promise.resolve(listed.map(rgbToHex).filter((c): c is string => Boolean(c)).slice(0, 3));
  const before = worked.get(src);
  if (before) return before;
  const work = new Promise<string[]>((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => { try { resolve(sampleColors(image, 3).map(rgbToHex).filter((c): c is string => Boolean(c)).slice(0, 3)); } catch { resolve([]); } };
    image.onerror = () => resolve([]);
    image.src = src;
  });
  worked.set(src, work);
  return work;
}

/** The colours patch for a picture: written with its source and key, so the settings step (sourceFollows) leaves it as it is. */
export function picturePatch(colours: readonly string[], key: string): Partial<Settings> {
  return { colourSource: 'picture', colorPreset: 'Own', browserTint: colours[0], frameGradient: colours.slice(1, 3), pictureColoursFor: key };
}
const NONE = 'none';
/** No picture on the New Tab while From my picture is chosen: the plain finish for now, the choice kept (the Colors row says so). */
export function noPicturePatch(s: Settings): Partial<Settings> {
  const off = colourSourcePatch(s, 'off', palettePreference(defaultAppearancePalette)) ?? {};
  return { ...off, colourSource: 'picture', pictureColoursFor: NONE };
}

/** Keeps the window's colours on the New Tab picture while From my picture is chosen (no theme on: a theme brings its own palette). One per window; a write
 *  only when the picture changed, so every window agrees after the first. */
export function usePictureColourKeeper(state: BrowserSnapshot, dispatch: (action: BrowserAction) => void, enabled = true): void {
  const s = state.settings, profile = state.activeBrowserProfileId ?? '';
  const privateProfile = Boolean(state.browserProfiles.find(item => item.id === profile)?.private);
  const on = enabled && !privateProfile && colourSourceOf(s) === 'picture' && !s.template;
  const shown = useSyncExternalStore(subscribe, () => (on ? shownPicture(profile) : null));
  useEffect(() => {
    if (!on) return;
    if (!shown) { if (s.pictureColoursFor !== NONE) dispatch({ type: 'settings.update', patch: noPicturePatch(s) }); return; }
    if (s.pictureColoursFor === shown.key) return;
    let live = true;
    void pictureColours(shown.src).then(colours => {
      if (!live) return;
      if (colours.length) dispatch({ type: 'settings.update', patch: picturePatch(colours, shown.key) });
      else if (s.pictureColoursFor !== NONE) dispatch({ type: 'settings.update', patch: noPicturePatch(s) });
    });
    return () => { live = false; };
  }, [on, shown?.key, shown?.src, s.pictureColoursFor]);   // eslint-disable-line react-hooks/exhaustive-deps
}
