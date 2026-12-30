import type { FrameMaterial, Settings } from './types';

/**
 * Your colours (Beta 14.1, the founder's "aura" colour picker): the data rules, pure so a test holds every one.
 *
 * - The colours a person adds with Acira's own picker are kept as swatches beside the 12 finishes (`ownColours`, at most OWN_LIMIT,
 *   six-digit lowercase hex, no repeats, the newest last).
 * - Choosing one is a finish like any other: `colorPreset: OWN_FINISH` with the colour as `browserTint` and `accentColor` (ui/theme.ts
 *   gives an own colour its frame by the fixed-lightness rule, ui/frameField.ts).
 * - With an own colour in use: `frameGradient` (one to three more colours, corner to corner on the frame's one field, 14.3), `frameGlow` (Ambient's
 *   light in those colours, still), `frameMaterial` (glass, matte, glossy). They belong to the profile's look (runtime/profileSettings.ts
 *   LOOK_KEYS), so they move with "This profile", with a profile copy and with the transfer's Look row.
 */
export const OWN_FINISH = 'Own';
export const OWN_LIMIT = 12;
export const GRADIENT_EXTRA = 3;
export const FRAME_MATERIALS: readonly FrameMaterial[] = ['glass', 'matte', 'glossy'];
const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);

/** A stored list of colours, cleaned: hex only, lowercase, no repeats, at most `limit` (the last ones kept). Undefined when nothing valid is left. */
export function cleanHexList(value: unknown, limit: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  for (const item of value) if (isHex(item)) { const hex = item.toLowerCase(); seen.delete(hex); seen.add(hex); }
  const list = [...seen].slice(-limit);
  return list.length ? list : undefined;
}
export const cleanMaterial = (value: unknown): FrameMaterial | undefined => FRAME_MATERIALS.includes(value as FrameMaterial) ? value as FrameMaterial : undefined;

/** Is an own colour the finish in use? */
export const isOwnFinish = (s: Pick<Settings, 'colorPreset' | 'browserTint'>): boolean => s.colorPreset === OWN_FINISH && isHex(s.browserTint);

/** The finish patch for one of your colours (Settings, the Appearance popup, the swatch row). */
export const ownFinishPatch = (hex: string): Pick<Settings, 'colorPreset' | 'accentColor' | 'browserTint'> => ({ colorPreset: OWN_FINISH, accentColor: hex.toLowerCase(), browserTint: hex.toLowerCase() });

/** Add a colour to the swatches (the picker's "Add colour"): it goes last; already there, it moves last; past the limit the oldest goes. */
export function addOwnColour(list: readonly string[] | undefined, hex: string): string[] {
  return cleanHexList([...(list ?? []), hex], OWN_LIMIT) ?? [];
}
/** Remove a swatch. If it was the colour in use, the finish goes back to the default (Porcelain): the caller applies `fallback`. Its place in a
 *  gradient goes too. */
export function removeOwnColour(s: Pick<Settings, 'ownColours' | 'frameGradient' | 'colorPreset' | 'browserTint'>, hex: string): Partial<Settings> & { inUse: boolean } {
  const gone = hex.toLowerCase(), keep = (s.ownColours ?? []).filter(item => item.toLowerCase() !== gone);
  const gradient = (s.frameGradient ?? []).filter(item => item.toLowerCase() !== gone);
  return { ownColours: keep, frameGradient: gradient, inUse: isOwnFinish(s) && (s.browserTint ?? '').toLowerCase() === gone };
}

/** The frame's colours in order, top to bottom: the own colour in use, then the gradient's (none when the finish is not an own colour). */
export function frameColours(s: Pick<Settings, 'colorPreset' | 'browserTint' | 'frameGradient'>): string[] {
  if (!isOwnFinish(s)) return [];
  const main = s.browserTint.toLowerCase();
  const extra: string[] = [];
  for (const item of Array.isArray(s.frameGradient) ? s.frameGradient : []) { if (!isHex(item)) continue; const hex = item.toLowerCase(); if (hex !== main && !extra.includes(hex)) extra.push(hex); }
  return [main, ...extra.slice(0, GRADIENT_EXTRA)];
}
/** The window's material, for every look (the founder, 24 Dec: colour and material are independent; Matte and Glossy are solid whatever the colour). */
export const frameMaterialOf = (s: Pick<Settings, 'frameMaterial'> & Partial<Pick<Settings, 'colorPreset' | 'browserTint'>>): FrameMaterial => cleanMaterial(s.frameMaterial) ?? 'glass';

/* WHERE THE COLOUR COMES FROM (the founder, 24 Dec): Off · From my picture · My colors, one choice beside Material.
 * - My colors: the own colours (colorPreset Own, browserTint, frameGradient), exactly as before.
 * - From my picture: the New Tab picture's colours, written into the same fields (ui/pictureColours.ts), so every painter takes them the way it takes your
 *   own; with a theme on, the theme's own palette (the theme writes it). Your own colours are put aside in colourSaved.own and come back exactly.
 * - Off: the plain finish of the swatches (Porcelain unless you pick another), no colour field anywhere. Your own colours stay saved.
 * Missing (a profile from before): a theme reads as From my picture, own colours as My colors, everything else Off, so nobody's window changes. */
export type ColourSource = 'off' | 'picture' | 'own';
const SOURCES: readonly ColourSource[] = ['off', 'picture', 'own'];
export const colourSourceOf = (s: Pick<Settings, 'colourSource' | 'template' | 'colorPreset' | 'browserTint'>): ColourSource =>
  SOURCES.includes(s.colourSource as ColourSource) ? s.colourSource as ColourSource : s.template ? 'picture' : isOwnFinish(s) ? 'own' : 'off';

type SourceFields = Pick<Settings, 'colourSource' | 'colourSaved' | 'template' | 'colorPreset' | 'browserTint' | 'accentColor' | 'frameGradient' | 'ownColours'>;
/** What the look in use would leave behind if another source took over: your own colours (My colors) or the plain finish (Off). */
function putAside(s: SourceFields): NonNullable<Settings['colourSaved']> {
  const saved = { ...(s.colourSaved ?? {}) }, now = colourSourceOf(s);
  if (now === 'own' && isOwnFinish(s) && !s.template) saved.own = { browserTint: s.browserTint.toLowerCase(), ...(isHex(s.accentColor) ? { accentColor: s.accentColor.toLowerCase() } : {}), frameGradient: (cleanHexList(s.frameGradient, GRADIENT_EXTRA) ?? []) };
  if (now === 'off' && !isOwnFinish(s) && s.colorPreset && isHex(s.browserTint)) saved.plain = { colorPreset: s.colorPreset, browserTint: s.browserTint.toLowerCase(), ...(isHex(s.accentColor) ? { accentColor: s.accentColor.toLowerCase() } : {}) };
  return saved;
}
/** Your own colours as they come back: the ones put aside, else the newest of your swatches; undefined when you have none yet (the caller opens the picker). */
export function ownColoursBack(s: SourceFields): Partial<Settings> | undefined {
  const own = putAside(s).own;
  if (own && isHex(own.browserTint)) return { colorPreset: OWN_FINISH, browserTint: own.browserTint, accentColor: own.accentColor ?? own.browserTint, frameGradient: own.frameGradient ?? [] };
  const last = (s.ownColours ?? []).filter(isHex).at(-1);
  return last ? { ...ownFinishPatch(last), frameGradient: [] } : undefined;
}
/** The patch for a press on the Colors row. `plain` is the default finish (Porcelain) for Off when no plain finish was put aside; `theme` the theme's own colours
 *  for From my theme. From my picture without a theme leaves the colours to the picture keeper (it writes them a moment later, once per picture). */
export function colourSourcePatch(s: SourceFields, next: ColourSource, plain: Pick<Settings, 'colorPreset' | 'browserTint' | 'accentColor'>, theme?: Partial<Settings>): Partial<Settings> | undefined {
  const saved = putAside(s);
  if (next === 'off') return { colourSource: 'off', colourSaved: saved, ...(saved.plain ? { colorPreset: saved.plain.colorPreset, browserTint: saved.plain.browserTint, accentColor: saved.plain.accentColor ?? plain.accentColor } : plain), frameGradient: [] };
  if (next === 'own') { const back = ownColoursBack({ ...s, colourSaved: saved }); return back ? { colourSource: 'own', colourSaved: saved, ...back } : undefined; }
  if (s.template && theme) return { colourSource: 'picture', colourSaved: saved, ...theme };
  return { colourSource: 'picture', colourSaved: saved, pictureColoursFor: '' };
}
/** A finish chosen anywhere else (a swatch, +, the colour editor, the Appearance pop-up): the source follows it, and your own colours are put aside first.
 *  A patch that names its source itself, a theme's, or the picture keeper's own write (it names its source) is left as it is. */
export function sourceFollows(s: SourceFields, patch: Partial<Settings>): Partial<Settings> {
  if (Object.hasOwn(patch, 'colourSource') || !Object.hasOwn(patch, 'colorPreset') || Object.hasOwn(patch, 'template')) return patch;
  const next: ColourSource = patch.colorPreset === OWN_FINISH ? 'own' : 'off', now = colourSourceOf(s);
  if (next === now) return { ...patch, colourSource: next };
  return { ...patch, colourSource: next, colourSaved: putAside(s) };
}
/* THE DIRECTION OF YOUR GRADIENT (the founder, 27 Dec): degrees as CSS counts them (0 up, 90 to the right, 180 down), in steps of 15. 135 is corner to corner, the frame's own way since
 * 14.3 and what a look without the setting has. It is kept as with the sidebar on the left; with the sidebar on the right the field is the mirror, as it always was. Only your own
 * colours turn (My colors): a theme and From my picture keep the corner-to-corner field they were drawn for. */
export const CORNER_ANGLE = 135, ANGLE_STEP = 15;
/** A stored direction, cleaned: a whole step from 0 to 345; undefined for corner to corner and for anything that is not a direction. */
export function cleanAngle(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const angle = ((Math.round(value / ANGLE_STEP) * ANGLE_STEP) % 360 + 360) % 360;
  return angle === CORNER_ANGLE ? undefined : angle;
}
/** The direction the frame's gradient runs now. */
export const frameAngleOf = (s: Partial<Pick<Settings, 'frameAngle' | 'colourSource' | 'template' | 'colorPreset' | 'browserTint'>>): number =>
  colourSourceOf(s as Settings) === 'own' && isOwnFinish(s as Settings) ? cleanAngle(s.frameAngle) ?? CORNER_ANGLE : CORNER_ANGLE;
/** The direction as it is seen: the mirror of the kept one while the sidebar stands on the right (and back). */
export const seenAngle = (angle: number, sidebarRight: boolean): number => sidebarRight ? (360 - angle) % 360 : angle;
/** Is the still glow in the own colours on? */
export const frameGlowOn = (s: Pick<Settings, 'colorPreset' | 'browserTint' | 'frameGlow'>): boolean => isOwnFinish(s) && s.frameGlow === true;
