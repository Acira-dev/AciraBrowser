import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { BrowserAction, BrowserSnapshot, Settings } from '../runtime/types';
import { colourSourceOf, colourSourcePatch, frameColours } from '../runtime/ownColours';
import { defaultAppearancePalette, palettePreference } from '../runtime/appearancePalettes';
import { readNewTabPreferences, selectedArtwork } from './newTabPreferences';
import { sampleColors } from './artColorSample';
import { useLeadWindow } from './windowActive';
import builtIn from './artColorTable.json';

/* FROM MY PICTURE (the founder, 24 Dec; runtime/ownColours.ts): the window takes the colours of the picture really showing on the New Tab: a painting, the daily one,
 * a photo from a collection, one of your own. Change the picture and the colours follow.
 * - Worked out ONCE per picture: the built-in paintings from the table made at build time (scripts/generate-art-colors.cjs), any other picture by one small
 *   sample (artColorSample.ts, 32 x 18) the first time it shows; kept by the picture's key, never per frame.
 * - Nothing about the picture leaves this computer. Collection photos are fetched by the main process, checked and served from this computer
 *   (desktop/artwork-remote.cjs), so the page reads its own copy and the sample needs no request. Only the colours are written, into the same fields as your
 *   own colours, so every painter takes them the same way; the look's transfer and sync carry the source, never the picture's colours (desktop/transfer/payload.cjs).
 * - The New Tab says which picture it shows (notePicture); a private window never does. Until a New Tab has shown one, the profile's chosen painting stands in.
 * - ONE writer (27 Dec, the founder: "when I changed the picture everything glitched out"): the settings are shared by every window and every view, the picture is not.
 *   Every view used to answer another view's write with its own, without end: the overlay's view (menus, pop-ups) kept the picture of its first look and fought
 *   the window's. Now only the window in front writes (windowActive.ts, never the overlay's view), and it writes on its own news alone, never on a settings change. */
type Shown = { key: string; src: string } | null;
const STORE = 'acira-picture-shown:';
const listeners = new Set<() => void>();
const noted = new Map<string, Shown>();
const known = new Map<string, string[]>(Object.entries(builtIn.pictures).map(([src, entry]) => [src, entry.colors]));
const worked = new Map<string, Promise<string[]>>();

/** A theme's own picture (newTabPreferences.ts templateArtwork): it comes with the theme's palette and is never the person's picture, so the colours of the time
 *  after the theme are not taken from it. */
const isThemePicture = (shown: Shown): boolean => Boolean(shown?.key.startsWith('template:'));
/** The New Tab's report: the picture it shows now, or null when the picture is turned off. A theme's picture leaves the person's own as the one last shown. */
export function notePicture(profile: string, shown: Shown): void {
  if (!profile || isThemePicture(shown)) return;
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
  try { const raw = localStorage.getItem(STORE + profile); if (raw) { const parsed = JSON.parse(raw) as Shown; if (isThemePicture(parsed)) throw new Error('a theme'); if (parsed === null || (typeof parsed?.key === 'string' && typeof parsed.src === 'string')) value = parsed; } else throw new Error('none'); }
  catch {
    // no New Tab has said yet (or it was a theme's, noted before 15.1): the profile's chosen painting, if its picture is on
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
    image.onerror = () => { worked.delete(src); resolve([]); };   // not kept: the next look may find it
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

/** The colours a window's frame has, as one word to compare; NONE while From my picture has no picture to take them from. */
const lookNow = (s: Settings): string => (s.pictureColoursFor === NONE ? NONE : frameColours(s).join('+'));
/** Keeps the colours on the picture, without React (so a test can let several run against one another). Call it with every new state. It acts on this window's own
 *  news alone: From my picture came on here (a press, a start, a theme taken off, the window came to the front), or this window's New Tab shows another picture. A change
 *  of the settings by anyone else is never answered, so two of them can not start a fight, whatever each believes. One write per piece of news, none when the
 *  colours are right already. */
export function createPictureKeeper(write: (patch: Partial<Settings>) => void, coloursOf: (src: string) => Promise<string[]> = pictureColours): (s: Settings, on: boolean, shown: Shown) => void {
  let news = '', turn = 0, latest: Settings, sent: string | null = null;
  return (s, on, shown) => {
    latest = s;
    if (!on) { news = ''; sent = null; turn += 1; return; }
    const asked = s.pictureColoursFor === '', now = JSON.stringify([asked, shown?.key ?? null, shown?.src ?? null]);
    if (now === news) return;
    news = now; turn += 1;
    const mine = turn;
    const settle = (colours: string[]) => {
      if (mine !== turn) return;
      const patch = shown && colours.length ? picturePatch(colours, shown.key) : noPicturePatch(latest), look = lookNow({ ...latest, ...patch });
      if (!asked && look === (sent ?? lookNow(latest))) return;   // `sent`: what this window wrote last, whether or not it has come back yet
      sent = look;
      write(patch);
    };
    if (shown) void coloursOf(shown.src).then(settle); else settle([]);
  };
}

/** Keeps the window's colours on the New Tab picture while From my picture is chosen (no theme on: a theme brings its own palette). */
export function usePictureColourKeeper(state: BrowserSnapshot, dispatch: (action: BrowserAction) => void, enabled = true): void {
  const s = state.settings, profile = state.activeBrowserProfileId ?? '', lead = useLeadWindow();
  const privateProfile = Boolean(state.browserProfiles.find(item => item.id === profile)?.private);
  const on = enabled && lead && !privateProfile && colourSourceOf(s) === 'picture' && !s.template;
  const shown = useSyncExternalStore(subscribe, () => (on ? shownPicture(profile) : null));
  const send = useRef(dispatch); send.current = dispatch;
  const keeper = useRef<ReturnType<typeof createPictureKeeper> | null>(null);
  keeper.current ??= createPictureKeeper(patch => send.current({ type: 'settings.update', patch }));
  useEffect(() => { keeper.current?.(s, on, shown); }, [s, on, shown]);
}
