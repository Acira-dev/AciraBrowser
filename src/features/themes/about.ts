import { TEMPLATES, type TemplateEntry, type ThemeAbout } from '../../templates/catalog';
import words from '../../templates/packs/themes.about.json';
import { appearancePalettes } from '../../runtime/appearancePalettes';
import { currentLocale, t, type MessageId } from '../../i18n';

/**
 * The themes' words (each pack's about.json, checked by qa/templates/add-pack.py and written, in the shop's order, to packs/themes.about.json). Only this page's chunk
 * imports them: the pack index Acira always loads carries none of them. Plain text only.
 *
 * INSPIRED BY. The founder asked for the real reference (7 Dec). Naming someone else's game or film beside our theme needs a lawyer's look and his own word before
 * anything is public, so the line has two forms and ONE build switch picks: VITE_THEMES_REAL_REFERENCE=1 (the try build) shows the real reference; without it
 * (the default for anything that could ever be released) the plain genre line shows.
 */
export const REAL_REFERENCE = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_THEMES_REAL_REFERENCE === '1';
export const ABOUT: Record<string, ThemeAbout> = Object.fromEntries((words as unknown as ThemeAbout[]).map(about => [(about as ThemeAbout & { name: string }).name, about]));
/** 14.10: one word of a pack in the interface language. Acira's catalogs carry every pack it ships by its id (themepack.<id>.<field>, written from the
 *  packs' about.json); a pack the app does not know yet keeps its own English. */
function packWord(name: string, field: string, english: string): string {
  // in English the pack's own words lead (a pack can come newer than the app; the English catalog copy only anchors the other languages)
  if (currentLocale() === 'en') return english;
  const id = `themepack.${name}.${field}` as MessageId, text = t(id);
  return text === id ? english : text;
}
const pair = (name: string, suffix: string, two: [string, string] | undefined): [string, string] | undefined => two && [packWord(name, `s1${suffix}`, two[0]), packWord(name, `s2${suffix}`, two[1])];
/** A theme's words as the page shows them: its line, its two sentences (day and night ones too), its material and its genre, in the interface language. */
export function localAbout(name: string): ThemeAbout {
  const about = ABOUT[name];
  if (!about) return about;
  return { ...about, line: packWord(name, 'line', about.line), sentences: pair(name, '', about.sentences)!,
    ...(about.lineDay ? { lineDay: packWord(name, 'lineDay', about.lineDay) } : {}), ...(about.lineNight ? { lineNight: packWord(name, 'lineNight', about.lineNight) } : {}),
    ...(about.sentencesDay ? { sentencesDay: pair(name, 'Day', about.sentencesDay) } : {}), ...(about.sentencesNight ? { sentencesNight: pair(name, 'Night', about.sentencesNight) } : {}),
    quiet: packWord(name, 'material', about.quiet), inspiredBy: { ...about.inspiredBy, genre: packWord(name, 'genre', about.inspiredBy.genre) } };
}
export function inspiredByLine(name: string, real = REAL_REFERENCE): string {
  const about = real ? ABOUT[name] : localAbout(name);
  if (!about) return '';
  return real ? about.inspiredBy.real : about.inspiredBy.genre;
}
/** A theme in the shop: its entry and its words. */
export interface ShopTheme { entry: TemplateEntry; about: ThemeAbout }
/** The themes the shop lists, in its order: a theme with a mark (a name that needs a lawyer's or a licence's word) only where the build shows the real names. */
export const shopThemes = (realNames: boolean): ShopTheme[] => TEMPLATES.flatMap(entry => { const about = ABOUT[entry.name]; return about && (realNames || !about.mark) ? [{ entry, about }] : []; });
/** "Create your own" with none of your own colours yet: Acira's own finishes to start from, six bands, each drawn as its Settings swatch (its light half and its dark half). */
export const OWN_BANDS = appearancePalettes.filter(p => p.category !== 'Neutral' && p.name !== 'Porcelain').slice(0, 6);
/** The colours the "Create your own" card's face shows: your own (at most six) when you have some, else every band's two halves. Never the plain tint under the bands
 *  (art lead, try 15: in Light with no colours of your own, the ink was picked from the light tint and read 1.0 : 1 on the dark bands). Pure. */
export const ownFaceColours = (own: readonly string[]): string[] => own.length ? own.slice(0, 6) : OWN_BANDS.flatMap(p => [p.light, p.dark]);
/** The ink on that face, from what it shows (art lead, Light, N1): dark ink on a light face (its colours' mean weighted level over half), light ink with a deeper foot on a dark one. Pure. */
export function ownInk(shown: readonly string[]): 'dark' | 'light' {
  const level = shown.reduce((a, c) => a + (0.2126 * parseInt(c.slice(1, 3), 16) + 0.7152 * parseInt(c.slice(3, 5), 16) + 0.0722 * parseInt(c.slice(5, 7), 16)) / 255, 0) / Math.max(1, shown.length);
  return shown.length && level > 0.5 ? 'dark' : 'light';
}
