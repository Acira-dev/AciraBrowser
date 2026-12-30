import { sourceFollows } from '../runtime/ownColours';
import type { Settings, ThemePackLoop, ThemeTweaks } from '../runtime/types';
import packIndex from './packs/index.json';

/**
 * Templates: a look laid over the unchanged Acira (an image behind the new-tab page, a light from the side on the window's frame, the open row and the open
 * Favorite dressed). Never a redesign: no control moves or changes size. This file is the only part that is always loaded: the names, the titles and the
 * settings each built-in template sets. Everything else (the values check, the baker, the layer's stylesheet, the follow script) is in the engine's own chunk
 * (templates/engine.ts), fetched only once a template is chosen.
 *
 * Choosing one is a settings patch `{ template: name }`; the reducer (runtime/core.ts) turns it into the pack's settings and keeps what they overwrote in
 * `templateSaved`. `{ template: '' }` puts that back exactly. A setting the person changes while a template is on leaves the snapshot: their choice wins.
 */
/** A built-in pack's name (src/templates/packs/index.json, written by qa/templates/add-pack.py). */
export type TemplateName = string;
export interface TemplateEntry {
  name: TemplateName;
  title: string;
  /** The settings the template sets (its pack's `settings` block, word for word). */
  settings: Partial<Settings>;
  /** The new-tab page's picture, shipped with the app, and its small picture for the picker. */
  image: string;
  thumb: string;
  /** It ships its texture tiles (public/templates/<name>/texture@1x.png, @2x): made by numpy's random numbers, so they are not drawn in the app. */
  texture: boolean;
  /** Its plates use the shared mottle field (templates/mottle-field.ts). */
  mottle: boolean;
  /** Its light's brightest colour (the pack's light.gold): the shop's "Get" band. */
  gold: string;
  /** Its accents to choose from (Make it yours): the made one first, then its light's sun, rose and gold (index.json, made by the add step). */
  accents: string[];
  /** The month it was made, "YYYY-MM" (about.made, carried into the index by the add step): its credit on the new tab and in the shop's details. */
  made: string;
  /** Day and night (the art lead's DAY-NIGHT.md): its day picture, shown while Acira is in Light (image.jpg is the night picture, shown in Dark); absent for a theme with one picture for both. */
  imageDay?: string;
  /** The day picture's own frame (the art lead, DAY-NIGHT.md "The frame follows the picture"): drawn in Light in place of the theme's, at render time only. */
  dayFrame?: DayFrame;
}
/** One loop: where it lies on its picture (`rect`, shares of the 16:9 picture: x0, y0, x1, y1), its file and what it is. Its own outer rows and columns are the still. */
export interface TemplateLoop { /** its own video, laid on the still at its rect: absent when the loop is its overlay alone (one additive layer over the plate) */ src?: string; rect?: [number, number, number, number]; type?: string; width?: number; height?: number; fps?: number;
  /** A second loop drawn over the first and the still, added to them (`plus-lighter`: black adds nothing), e.g. rain over a whole picture at half size. It has its own rect
   *  (it may be the whole picture) and its own length; it plays and stops with the loop under it. Downloaded in the same "live" pack, checked like every file of it. */
  overlay?: TemplateOverlay;
  /** The dry plate: the whole picture without what the overlay adds (rain painted into the still would show twice). While the loop plays it stands in for the
   *  still, under the loop and the overlay; paused or off, the still itself. Its first frames with the plate make the still, so the switch does not show. */
  plate?: TemplatePlate }
export interface TemplateOverlay { src: string; rect: [number, number, number, number]; type: string; width: number; height: number; fps: number; blend: 'plus-lighter' }
export interface TemplatePlate { src: string; width: number; height: number }
/**
 * Live (14.9; the design notes): the moving part of a theme's night and day pictures, each a seamless loop laid on the still at its rect,
 * downloaded with the theme's "live" pack. Which themes have one, and where, is the PACK INDEX's (desktop/theme-packs.cjs: built in, or a newer one from Acira
 * Cloud), never this bundled list: ui/themePacks.ts packLive gives it to the pages.
 */
export interface TemplateLive { night?: TemplateLoop; day?: TemplateLoop }
/** The Live part's switch (14.9, the shop's fourth part): on is `live: true`; off leaves the key out, so a theme's dials never hold `live: false`. */
export const withLive = (tweaks: ThemeTweaks, on: boolean): ThemeTweaks => { const { live: _was, ...rest } = tweaks; void _was; return on ? { ...rest, live: true } : rest; };
/** The loop for the picture shown, or null: the theme carries one for that picture and its Live switch is on (themeTweaks[name].live). */
export const liveLoop = (entry: TemplateEntry | undefined, tweaks: ThemeTweaks | undefined, pictureShown: string, live: TemplateLive | undefined): TemplateLoop | null =>
  !entry || !live || tweaks?.live !== true ? null : loopFor(entry, pictureShown, live);
/** The loop of a picture of the theme (its full-size or its shop picture, night or day), whatever the switch says. */
export function loopFor(entry: TemplateEntry, pictureShown: string, live: TemplateLive | undefined): TemplateLoop | null {
  const day = !!entry.imageDay && (pictureShown === entry.imageDay || /\/world-day-\d+\.webp$/.test(pictureShown));
  return (day ? live?.day : live?.night) ?? null;
}
/** The frame keys that follow the picture; the accent stays one per theme. */
export const DAY_FRAME_KEYS = ['browserTint', 'ownColours', 'frameGradient'] as const;
export type DayFrame = Pick<Settings, typeof DAY_FRAME_KEYS[number]>;
/** A theme's words for the shop (packs/<name>.about.json, checked by qa/templates/add-pack.py, all of them in packs/themes.about.json, which only the Themes page imports). Plain text only. */
export interface ThemeAbout { title: string; line: string; sentences: [string, string]; changes: { image: string; light: string; rows: string }; material: string; inspiredBy: { real: string; genre: string }; colours: string[]; mark: null | 'lawyer' | 'licence';
  /** 1 is shown first (the shop's hero when no theme is in use) */ order: number;
  /** where the three changes sit on the large picture, as shares of its width and height */ points: { image: [number, number]; light: [number, number]; rows: [number, number] };
  /** the material phrase under the name in the details (8 Dec) */ quiet: string;
  /** the picture's focal point, as shares: the world is shown there on cards, the hero and the details */ focus: [number, number];
  /** the day picture's own focal point (DAY-NIGHT.md), when it differs from the night one's */ focusDay?: [number, number];
  /** the words follow the picture in view (the art lead's COPY.md, "Day and night words"): each used in place of line / sentences when its picture is shown */
  lineDay?: string; sentencesDay?: [string, string]; lineNight?: string; sentencesNight?: [string, string] }
/** What a template overwrote: the person's own values of the keys it set, as they were when it was chosen. */
export interface TemplateSaved { settings: Partial<Settings>; /** keys that had no value of their own before the template: taken back to none */ absent?: string[] }

/** The built-in templates, in the order the picker shows them: the pack index (its name, title, the settings it sets, and whether it ships a texture or uses the mottle). */
/** A loop's own identity for a page: the addresses of all its files (one changed file is another loop; none changed, the same one, whatever the part's version). */
export const loopKey = (loop: TemplateLoop): string => [loop.src, loop.overlay?.src, loop.plate?.src].filter(Boolean).join(' ');
/** A theme's published loops as the pack index places them (ThemePackIndex), with their files at the theme's pack address; `?v=` names the file's own mark (the
 *  part's version without one), so a changed file is a new source and an unchanged one goes on playing. Pure. */
export function loopsFrom(name: string, version: string, loops: { night?: ThemePackLoop; day?: ThemePackLoop }, marks?: Record<string, string>): TemplateLive {
  const at = (file: string) => `/templates/${name}/${file}?v=${marks?.[file] ?? version}`, out: TemplateLive = {};
  for (const which of ['night', 'day'] as const) {
    const l = loops[which]; if (!l) continue;
    out[which] = { ...(l.type ? { src: at(`${which}.mp4`), rect: l.rect, type: l.type, width: l.width, height: l.height, fps: l.fps } : {}),
      ...(l.overlay ? { overlay: { src: at(l.overlay.file), rect: l.overlay.rect, type: l.overlay.type, width: l.overlay.width, height: l.overlay.height, fps: l.overlay.fps, blend: l.overlay.blend } } : {}),
      ...(l.plate ? { plate: { src: at(l.plate.file), width: l.plate.width, height: l.plate.height } } : {}) };
  }
  return out;
}
export const TEMPLATES: readonly TemplateEntry[] = (packIndex as unknown as { name: string; title: string; settings: Partial<Settings>; texture: boolean; mottle: boolean; gold: string; accents?: string[]; made?: string; day?: boolean; dayFrame?: DayFrame }[]).map(entry => ({
  name: entry.name, title: entry.title, settings: entry.settings, texture: entry.texture, mottle: entry.mottle, gold: entry.gold, accents: entry.accents ?? [], made: entry.made ?? '2026-12',
  image: `/templates/${entry.name}/image.jpg`, thumb: `/templates/${entry.name}/thumb.jpg`, ...(entry.day ? { imageDay: `/templates/${entry.name}/image-day.jpg` } : {}), ...(entry.dayFrame ? { dayFrame: entry.dayFrame } : {}),
}));
export const TEMPLATE_NAMES: readonly TemplateName[] = TEMPLATES.map(entry => entry.name);
export const templateNamed = (name: unknown): TemplateEntry | undefined => TEMPLATES.find(entry => entry.name === name);

/** The themes you have, in the shop's order, known names only, each once. */
export const ownedThemes = (value: unknown): string[] => (Array.isArray(value) ? TEMPLATES.map(t => t.name).filter(n => value.includes(n)) : []);
/** The button on a theme's card and in its details: "Get" (not yours), "Use" (yours, not on), "In use" (on). */
export type ThemeButton = 'get' | 'use' | 'in-use';
export const themeButton = (settings: Pick<Settings, 'template' | 'themesOwned'>, name: string): ThemeButton => (!ownedThemes(settings.themesOwned).includes(name) ? 'get' : settings.template === name ? 'in-use' : 'use');
/** The patches the shop sends: Get adds the theme to your list (nothing else changes); Use turns it on; Remove takes it off your list (and off Acira first, if it is on). */
export const getThemePatch = (settings: Pick<Settings, 'themesOwned'>, name: string): Partial<Settings> => ({ themesOwned: ownedThemes([...ownedThemes(settings.themesOwned), name]) });
export const themeOnPatch = (name: string): Partial<Settings> => ({ template: name });
export const removeThemePatch = (settings: Pick<Settings, 'themesOwned'>, name: string): Partial<Settings> => ({ themesOwned: ownedThemes(settings.themesOwned).filter(n => n !== name) });
/** What taking a template off writes back: the person's own values, and every key that had none taken back to none. */
const restoreOf = (saved: TemplateSaved): Partial<Settings> => ({ ...copy(saved.settings), ...Object.fromEntries((saved.absent ?? []).map(key => [key, undefined])) });
const copy = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
/** 14.10 (founder, 15 Dec: a theme "overrides everything, and kind of removes the colors that you put"): the person's own colour for each piece of the window (the colour
 *  editor's Pages, Sidebar and frame, Toolbar, Tabs). No theme sets them, so they are cleared while it is on (its colours show everywhere) and put back when it goes. */
export const THEME_CLEARS = ['surfaceColor', 'sidebarColor', 'toolbarColor', 'tabColor'] as const satisfies readonly (keyof Settings)[];
/** The colour fields a theme's palette is written into (what From my theme on the Colors row writes again: settings/colourEditor/ColourEditor.tsx themeColours). */
const PALETTE = ['colorPreset', 'browserTint', 'accentColor', 'frameGradient'] as const satisfies readonly (keyof Settings)[];
/** The keys a template takes over: its settings, the person's piece colours, and Noël (a template and Noël dress the same row and frame, so they are one or the other). */
const takenKeys = (entry: TemplateEntry): (keyof Settings)[] => [...Object.keys(entry.settings), ...THEME_CLEARS, 'noelOn', 'colourSource'] as (keyof Settings)[];

/**
 * The reducer's step for templates (pure). `effective` is what the person sees now (the profile's own look included), `shared` the stored settings, `patch`
 * the incoming one. Returns the patch to apply instead: a template chosen becomes its settings plus the snapshot; a template taken off becomes the snapshot;
 * any other patch while a template is on drops its keys from the snapshot (Noël switched on takes the template off). Keys the incoming patch names itself
 * always win over the template's and over the snapshot's.
 */
/** The settings a theme puts on, with the person's chosen accent (Make it yours) in place of the made one. Its Look (the shop's SHOP-INTERACTION 2): Always dark puts
 *  Acira's Dark appearance on with it; Follow Acira (the default) leaves the person's appearance as it is, so in Light the theme shows its Light bake (8 Dec, round 3:
 *  every pack's own appearance is dark, and turning one on in Light made Acira dark whatever Look said). */
export function themeSettings(entry: TemplateEntry, tweaks?: { accent?: number; look?: 'follow' | 'dark' }): Partial<Settings> {
  const accent = tweaks?.accent ? entry.accents[tweaks.accent] : undefined, { appearance, ...rest } = entry.settings;
  // 24 Dec: a theme's colours are From my picture (From my theme on the Colors row); taking the theme off puts the source back with the rest
  return { ...rest, colourSource: 'picture', ...(tweaks?.look === 'dark' && appearance ? { appearance } : {}), ...(accent ? { accentColor: accent } : {}) };
}
/** Look on the theme in use says what the window does: Always dark, and then Light or System chosen by hand in Settings, is Follow Acira (the choice made last holds), so Always dark can be
 *  pressed again, and moving another dial does not bring Dark back. A theme not in use keeps its stored word: it is what putting it on does. */
export function wornLook<T extends { look?: 'follow' | 'dark' }>(tweaks: T, inUse: boolean, appearance: Settings['appearance']): T { return inUse && tweaks.look === 'dark' && appearance !== 'dark' ? { ...tweaks, look: 'follow' } : tweaks; }
/** Hold to compare (the shop's details): the look a theme in use would leave if it were taken off now (its snapshot put back, no theme), for a moment only; nothing is written. */
export function themeOffSettings(settings: Pick<Settings, 'templateSaved'>): Partial<Settings> {
  const saved = settings.templateSaved && typeof settings.templateSaved === 'object' ? settings.templateSaved : null;
  return { ...(saved ? restoreOf(saved) : {}), template: '' };
}
export function templateSettingsPatch(effective: Settings, shared: Pick<Settings, 'template' | 'templateSaved' | 'themesOwned' | 'themeTweaks'>, incoming: Partial<Settings>): Partial<Settings> {
  const current = templateNamed(shared.template), saved = shared.templateSaved && typeof shared.templateSaved === 'object' ? shared.templateSaved : null;
  // THE THEMES SHOP (founder, 7 Dec 12:50): a theme is yours once you "Get" it (the list themesOwned, kept on this Mac with the other appearance settings). One you have
  // not got cannot be turned on (the request is dropped, the rest of the patch stands); taking one off your list while it is on puts Acira back first (as None does).
  // 24 Dec: a finish chosen anywhere (a swatch, +, the colour editor, the Appearance pop-up) also sets where the colour comes from (runtime/ownColours.ts)
  let patch = sourceFollows(effective, incoming);
  const owned = Object.hasOwn(patch, 'themesOwned') ? ownedThemes(patch.themesOwned) : ownedThemes(shared.themesOwned);
  if (Object.hasOwn(patch, 'themesOwned')) patch = { ...patch, themesOwned: owned };
  if (Object.hasOwn(patch, 'template') && patch.template && !owned.includes(String(patch.template))) { const { template: _drop, ...rest } = patch; void _drop; patch = rest; }
  if (current && !owned.includes(current.name) && !Object.hasOwn(patch, 'template')) patch = { ...patch, template: '' };
  const own = (exclude: string[]) => Object.fromEntries(Object.entries(patch).filter(([key]) => !exclude.includes(key))) as Partial<Settings>;
  if (Object.hasOwn(patch, 'template')) {
    const next = templateNamed(patch.template);
    if (next) {
      const kept: Partial<Settings> = current && saved ? copy(saved.settings) : {}, absent = new Set<string>(current && saved ? saved.absent ?? [] : []);
      // a key that had no value of its own is remembered as absent (a JSON copy would lose it, and None would leave the theme's value behind: found 7 Dec on a fresh profile)
      for (const key of takenKeys(next)) if (!Object.hasOwn(kept, key) && !absent.has(key)) { if (effective[key] === undefined) absent.add(key); else (kept as Record<string, unknown>)[key] = copy(effective[key]); }
      // from one theme (or the same one with a new Look) to another: what the person had comes back first, so a key the new one does not set (Follow's appearance) is theirs again
      return { ...(current && saved ? restoreOf(saved) : {}), ...copy(themeSettings(next, (Object.hasOwn(patch, 'themeTweaks') ? patch.themeTweaks : shared.themeTweaks)?.[next.name])), ...Object.fromEntries(THEME_CLEARS.map(key => [key, undefined])), noelOn: false, ...own(['template', 'templateSaved']), template: next.name, templateSaved: { settings: kept, ...(absent.size ? { absent: [...absent] } : {}) } };
    }
    if (!current) return { ...own(['template', 'templateSaved']), template: '', templateSaved: null };
    return { ...(saved ? restoreOf(saved) : {}), ...own(['template', 'templateSaved']), template: '', templateSaved: null };
  }
  if (!current || !saved) return patch;
  if (patch.noelOn === true) return { ...restoreOf(saved), ...own(['templateSaved']), template: '', templateSaved: null };
  // 27 Dec (the founder: No theme, and the window still wore Neon Coast's purple): From my theme on the Colors row gives the theme's own palette back to the window. Those values are the theme's,
  // not a choice that outlives it, so they do not push yours out of the snapshot; a colour chosen while the theme was on (Off, My colors) goes into it as the one to come back to.
  const themes = new Set<string>(patch.colourSource === 'picture' ? PALETTE.filter(key => Object.hasOwn(patch, key)) : []), gone = (key: string) => Object.hasOwn(patch, key) && !themes.has(key);
  const left = Object.fromEntries(Object.entries(saved.settings).filter(([key]) => !gone(key))), stillAbsent = (saved.absent ?? []).filter(key => !gone(key));
  let added = false;
  for (const key of themes) if (!Object.hasOwn(left, key) && !stillAbsent.includes(key)) { added = true; const now = effective[key as keyof Settings]; if (now === undefined) stillAbsent.push(key); else left[key] = copy(now) as never; }
  return !added && Object.keys(left).length === Object.keys(saved.settings).length && stillAbsent.length === (saved.absent ?? []).length ? patch : { ...own(['templateSaved']), templateSaved: { settings: left, ...(stillAbsent.length ? { absent: stillAbsent } : {}) } };
}

/** A stored template that is not a built-in one (an older or newer app wrote it) is no template; its snapshot is dropped with it. */
export function cleanTemplate(settings: Partial<Settings>): void {
  // the list of yours: known names only; a theme chosen before the shop existed (a try build) is yours, so it stays on
  settings.themesOwned = ownedThemes(settings.themesOwned);
  if (templateNamed(settings.template) && !settings.themesOwned.includes(String(settings.template))) settings.themesOwned = ownedThemes([...settings.themesOwned, settings.template]);
  if (settings.templateSaved && (typeof settings.templateSaved !== 'object' || !settings.templateSaved.settings || typeof settings.templateSaved.settings !== 'object')) settings.templateSaved = null;
  if (settings.templateSaved && settings.templateSaved.absent !== undefined && !(Array.isArray(settings.templateSaved.absent) && settings.templateSaved.absent.every(k => typeof k === 'string'))) delete settings.templateSaved.absent;
  // a theme this build does not have (taken out of the shop: North Hearth and Quiet Floor, 9 Dec; or an older or newer app's): no theme, and what it overwrote is put back
  // exactly, as None does, so the person's own look comes back rather than the removed theme's colours
  if (settings.template !== undefined && !templateNamed(settings.template)) {
    const saved = settings.templateSaved;
    if (saved) for (const [key, value] of Object.entries(restoreOf(saved))) { if (value === undefined) delete (settings as Record<string, unknown>)[key]; else (settings as Record<string, unknown>)[key] = value; }
    settings.template = ''; settings.templateSaved = null;
    // the copy of the look the reducer keeps beside it (runtime/core.ts writes it on every change): the same colours again
    if (saved && settings.stylePreferences) settings.stylePreferences = { ...settings.stylePreferences, acira: { ...settings.stylePreferences.acira, appearance: settings.appearance, accentColor: settings.accentColor, browserTint: settings.browserTint, colorPreset: settings.colorPreset } } as Settings['stylePreferences'];
  }
  // a theme's dials only for themes this build has (main refuses a dials patch naming any other, so a stale one would stop the next change of them)
  if (settings.themeTweaks && typeof settings.themeTweaks === 'object' && !Array.isArray(settings.themeTweaks)) {
    for (const name of Object.keys(settings.themeTweaks)) if (!templateNamed(name)) delete settings.themeTweaks[name];
  }
}

/** A theme's credit (THEME-DESIGN-STUDY P5): "Acira, <month year>" in the interface's language, from the month it was made. */
export function themeMade(made: string, locale: string): string {
  const [y, m] = made.split('-').map(Number);
  try { return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, (m || 12) - 1, 15))); } catch { return made; }
}
/** The picture a theme shows: its day picture in Light when it has one, else its one (night) picture. */
export const themePicture = (entry: Pick<TemplateEntry, 'image' | 'imageDay'>, light: boolean): string => (light && entry.imageDay ? entry.imageDay : entry.image);
/** 14.9: the same world from the shop's own pictures, built in (1680 wide): what the New Tab shows until the theme's full-size picture has come down (desktop/theme-packs.cjs). */
export const shopWorld = (entry: Pick<TemplateEntry, 'name' | 'imageDay'>, light: boolean): string => `/templates/${entry.name}/shop/${light && entry.imageDay ? 'world-day' : 'world'}-1680.webp`;
/**
 * The frame follows the picture (DAY-NIGHT.md, decided 8 Dec): while Acira is in Light, a theme with a day picture draws its frame in the day file's tint and gradient. Render time only:
 * the stored settings stay the theme's (None restores them exactly), and a frame key the person has set themself since (it no longer equals the theme's) stays theirs.
 */
export function withDayFrame<S extends Partial<Settings>>(settings: S, light: boolean, lookup: (name: unknown) => Pick<TemplateEntry, 'settings' | 'dayFrame'> | undefined = templateNamed): S {
  const entry = light ? lookup(settings.template) : undefined, day = entry?.dayFrame; if (!entry || !day) return settings;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const over = Object.fromEntries(DAY_FRAME_KEYS.filter(k => day[k] !== undefined && same(settings[k], entry.settings[k])).map(k => [k, day[k]]));
  return Object.keys(over).length ? { ...settings, ...over } : settings;
}
