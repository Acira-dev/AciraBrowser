import type { ActiveBorderStyle, FrameMaterial, Settings } from './types';
import { CORNER_ANGLE, GRADIENT_EXTRA, OWN_FINISH, addOwnColour, cleanAngle, cleanHexList, cleanMaterial, frameColours, isHex } from './ownColours';
import { appearancePalette, defaultAppearancePalette, palettePreference } from './appearancePalettes';

/**
 * Your own themes (b149, the founder 7 Dec: "create ur own theme ... for now itll be still simple like we have"): a look made in the colour editor, saved under a
 * name and used again in one press. Simple next to the shop's themes (no picture, no side light, no plates): exactly what the editor sets, nothing more.
 *
 * - A theme keeps the look's own keys (`OWN_THEME_KEYS`): the colour (a ready finish or one of yours) and its accent, the gradient's extra colours, the material,
 *   the glow, Window opacity, the active border, and the four part colours. A part with no colour of its own is kept as absent, and using the theme takes it back
 *   to none (it follows the colour), so a theme always looks the same whatever was on before.
 * - Using one is ONE settings patch: the look, the theme's colours added to your swatches, and `template: ''` (a shop theme that is on goes off first: the
 *   templates' reducer puts its snapshot back and the keys named here win, templates/catalog.ts). In the Theme row it is one choice like the others.
 * - Stored with the appearance settings (`ownThemes`, shared by the profiles like the shop's list), at most OWN_THEME_LIMIT, each with an id that never changes.
 * Pure: a test holds every rule.
 */
export interface OwnThemeLook {
  colorPreset: string; accentColor: string; browserTint: string;
  frameGradient?: string[]; frameAngle?: number; frameMaterial?: FrameMaterial; frameGlow?: boolean; glassOpacity?: number; activeBorder?: ActiveBorderStyle;
  surfaceColor?: string; sidebarColor?: string; toolbarColor?: string; tabColor?: string;
}
export interface OwnTheme { id: string; name: string; look: OwnThemeLook }
export const OWN_THEME_LIMIT = 12;
export const OWN_THEME_NAME_MAX = 40;
const PARTS = ['surfaceColor', 'sidebarColor', 'toolbarColor', 'tabColor'] as const;
const BORDERS: readonly ActiveBorderStyle[] = ['divider-fade', 'lit-edge', 'hairline', 'inner-light', 'plain'];
/** Every key a theme sets when it is used (the absent ones are taken back to none). */
export const OWN_THEME_KEYS = ['colorPreset', 'accentColor', 'browserTint', 'frameGradient', 'frameAngle', 'frameMaterial', 'frameGlow', 'glassOpacity', 'activeBorder', ...PARTS] as const;

/** The look in use now, as a theme keeps it. */
export function lookOf(s: Partial<Settings>): OwnThemeLook {
  const own = s.colorPreset === OWN_FINISH && isHex(s.browserTint);
  const look: OwnThemeLook = { colorPreset: String(s.colorPreset ?? ''), accentColor: String(s.accentColor ?? ''), browserTint: String(s.browserTint ?? '') };
  if (own) {
    const field = frameColours(s as Settings);
    if (field.length > 1) { look.frameGradient = field.slice(1); const angle = cleanAngle(s.frameAngle); if (angle !== undefined) look.frameAngle = angle; }
    const material = cleanMaterial(s.frameMaterial); if (material && material !== 'glass') look.frameMaterial = material;
    if (s.frameGlow === true) look.frameGlow = true;
  }
  if (typeof s.glassOpacity === 'number') look.glassOpacity = s.glassOpacity;
  if (s.activeBorder && BORDERS.includes(s.activeBorder)) look.activeBorder = s.activeBorder;
  for (const key of PARTS) if (isHex(s[key])) look[key] = String(s[key]).toLowerCase();
  return look;
}

/** Is this look the one in use now? (The Theme row marks it; the editor names it.) */
export function sameLook(s: Partial<Settings>, look: OwnThemeLook): boolean {
  const now = lookOf(s), keys = new Set([...Object.keys(now), ...Object.keys(look)]) as Set<keyof OwnThemeLook>;
  for (const key of keys) {
    const a = now[key], b = look[key];
    if (Array.isArray(a) || Array.isArray(b)) { if (JSON.stringify((a ?? []) as string[]) !== JSON.stringify((b ?? []) as string[])) return false; continue; }
    if (key === 'glassOpacity' || key === 'activeBorder') { if (a !== undefined && b !== undefined && a !== b) return false; continue; }   // a theme saved before these were set keeps what is on
    if (String(a ?? '').toLowerCase() !== String(b ?? '').toLowerCase()) return false;
  }
  return true;
}

/** The patch that puts a theme on: its look, every key it does not set taken back to none, its colours added to your swatches, and no shop theme. */
export function ownThemePatch(s: Pick<Settings, 'ownColours'>, theme: OwnTheme): Partial<Settings> {
  const look = theme.look, patch: Partial<Settings> = { template: '' };
  for (const key of OWN_THEME_KEYS) (patch as Record<string, unknown>)[key] = look[key];
  if (!look.frameGradient) patch.frameGradient = [];
  if (look.frameAngle === undefined) patch.frameAngle = CORNER_ANGLE;
  if (look.frameGlow !== true) patch.frameGlow = false;
  if (look.glassOpacity === undefined) delete patch.glassOpacity;
  if (look.activeBorder === undefined) delete patch.activeBorder;
  let swatches = s.ownColours ?? [];
  if (look.colorPreset === OWN_FINISH) for (const hex of [look.browserTint, ...(look.frameGradient ?? [])]) if (!swatches.map(c => c.toLowerCase()).includes(hex.toLowerCase())) swatches = addOwnColour(swatches, hex);
  if (swatches !== (s.ownColours ?? [])) patch.ownColours = swatches;
  return patch;
}

/** None in the Theme row: no theme at all. A shop theme that is on goes off (the templates' reducer puts back what it changed); one of yours that is on gives way to
 *  Acira's own colour (no gradient, material, glow or part colours; Window opacity and the active border stay as they are). Your theme stays in the row. */
export function noThemePatch(s: Partial<Settings>): Partial<Settings> {
  if (s.template || !ownThemeInUse(s)) return { template: '' };
  const patch: Partial<Settings> = { template: '', ...palettePreference(defaultAppearancePalette), frameGradient: [], frameAngle: CORNER_ANGLE, frameGlow: false, frameMaterial: undefined };
  for (const key of PARTS) patch[key] = undefined;
  return patch;
}

/** A name for a new theme: its colours in words ("Violet and Amber"), made unique with a number. `words` names a colour (the picker's own words). */
export function newThemeName(s: Partial<Settings>, list: readonly OwnTheme[], words: (hex: string) => string, readyName: (preset: string) => string, joiner: (a: string, b: string) => string): string {
  const own = s.colorPreset === OWN_FINISH && isHex(s.browserTint);
  const field = own ? frameColours(s as Settings) : [];
  let base = own ? (field.length > 1 ? joiner(words(field[0]), words(field[field.length - 1])) : words(field[0])) : readyName(String(s.colorPreset ?? ''));
  base = base.slice(0, OWN_THEME_NAME_MAX).trim() || 'Theme';
  const taken = new Set(list.map(t => t.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 100; n++) { const name = `${base} ${n}`.slice(0, OWN_THEME_NAME_MAX); if (!taken.has(name.toLowerCase())) return name; }
  return base;
}

/** Save the look in use as a new theme (last in the list). At the limit nothing is added: the caller says so (a theme is never dropped silently). */
export function saveOwnTheme(list: readonly OwnTheme[] | undefined, s: Partial<Settings>, name: string, id: string): OwnTheme[] {
  const now = list ?? [];
  if (now.length >= OWN_THEME_LIMIT) return [...now];
  return [...now, { id, name: cleanName(name) || 'Theme', look: lookOf(s) }];
}
/** Put the look in use into a theme that exists (its name and place stay). */
export const updateOwnTheme = (list: readonly OwnTheme[] | undefined, id: string, s: Partial<Settings>): OwnTheme[] => (list ?? []).map(t => (t.id === id ? { ...t, look: lookOf(s) } : t));
export const renameOwnTheme = (list: readonly OwnTheme[] | undefined, id: string, name: string): OwnTheme[] => (list ?? []).map(t => (t.id === id && cleanName(name) ? { ...t, name: cleanName(name) } : t));
export const removeOwnTheme = (list: readonly OwnTheme[] | undefined, id: string): OwnTheme[] => (list ?? []).filter(t => t.id !== id);
/** The theme in use, if the look in use is one of them (the first that matches). */
export const ownThemeInUse = (s: Partial<Settings>): OwnTheme | undefined => (s.template ? undefined : (s.ownThemes ?? []).find(t => sameLook(s, t.look)));

const cleanName = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, OWN_THEME_NAME_MAX) : '');
/** A stored list, cleaned (restore, transfer): known keys and valid values only, at most the limit, ids unique. Undefined when nothing valid is left. */
export function cleanOwnThemes(value: unknown): OwnTheme[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: OwnTheme[] = [], ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, look } = item as { id?: unknown; name?: unknown; look?: Record<string, unknown> };
    if (typeof id !== 'string' || !/^[\w-]{1,40}$/.test(id) || ids.has(id) || !cleanName(name) || !look || typeof look !== 'object') continue;
    const preset = String(look.colorPreset ?? '');
    if (!isHex(look.browserTint) || !isHex(look.accentColor) || !(preset === OWN_FINISH || appearancePalette(preset) || preset === 'Custom')) continue;
    const clean: OwnThemeLook = { colorPreset: preset, accentColor: String(look.accentColor).toLowerCase(), browserTint: String(look.browserTint).toLowerCase() };
    const gradient = cleanHexList(look.frameGradient, GRADIENT_EXTRA); if (gradient) clean.frameGradient = gradient;
    const angle = cleanAngle(look.frameAngle); if (gradient && angle !== undefined) clean.frameAngle = angle;
    const material = cleanMaterial(look.frameMaterial); if (material) clean.frameMaterial = material;
    if (look.frameGlow === true) clean.frameGlow = true;
    if (typeof look.glassOpacity === 'number' && look.glassOpacity >= 40 && look.glassOpacity <= 100) clean.glassOpacity = Math.round(look.glassOpacity);
    if (BORDERS.includes(look.activeBorder as ActiveBorderStyle)) clean.activeBorder = look.activeBorder as ActiveBorderStyle;
    for (const key of PARTS) if (isHex(look[key])) clean[key] = String(look[key]).toLowerCase();
    ids.add(id); out.push({ id, name: cleanName(name), look: clean });
    if (out.length >= OWN_THEME_LIMIT) break;
  }
  return out.length ? out : undefined;
}
