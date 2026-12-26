import type { ThemeTweaks } from '../../runtime/types';

/**
 * The theme code (the shop's 2b, 8 Dec): a theme and its dials as one short line of plain text, to copy and to paste. Nothing personal in it, no network, never run or
 * fetched: a pasted code is only read against this exact shape, with known theme names and every value in range, and anything else is refused.
 *   acira-theme:<name>:L<light 50..140>:G<grain 0..100>:A<accent 0..3>:P<picture><side light><tabs>     e.g. acira-theme:rain-neon:L115:G40:A2:P101
 */
export const CODE_PREFIX = 'acira-theme';
export const CODE_MAX = 80;
const SHAPE = /^acira-theme:([a-z][a-z-]{0,39}):L(\d{2,3}):G(\d{1,3}):A(\d):P([01])([01])([01])$/;
export interface ThemeCode { name: string; tweaks: Required<Pick<ThemeTweaks, 'light' | 'grain' | 'accent'>> & { parts: { picture: boolean; light: boolean; tabs: boolean } } }

export function writeThemeCode(name: string, t: ThemeTweaks = {}): string {
  const p = t.parts ?? {}, on = (v: boolean | undefined) => (v === false ? '0' : '1');
  return `${CODE_PREFIX}:${name}:L${t.light ?? 100}:G${t.grain ?? 100}:A${t.accent ?? 0}:P${on(p.picture)}${on(p.light)}${on(p.tabs)}`;
}
/** The code read back, or null: `known` is the list of theme names the shop shows. */
export function readThemeCode(text: unknown, known: readonly string[]): ThemeCode | null {
  if (typeof text !== 'string' || text.length > CODE_MAX * 2) return null;
  const code = text.trim();
  if (code.length > CODE_MAX) return null;
  const m = SHAPE.exec(code); if (!m) return null;
  const [, name, l, g, a, pp, pl, pt] = m, light = Number(l), grain = Number(g), accent = Number(a);
  if (!known.includes(name)) return null;
  if (light < 50 || light > 140 || grain < 0 || grain > 100 || accent > 3) return null;
  return { name, tweaks: { light, grain, accent, parts: { picture: pp === '1', light: pl === '1', tabs: pt === '1' } } };
}
