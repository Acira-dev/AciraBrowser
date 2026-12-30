import type { BrowserSnapshot, TabGroupColor, TabSession } from './types';
import { tabIsPinned } from './pinnedFolders';

/**
 * 15.1: a person's own icon on a pinned tab or a Favorite.
 *
 * One short string, so it is checked, saved, moved and synced as one value: `<kind>:<color or nothing>:<what it is>`, the free part last.
 *   `i::star`, `i:blue:star`   a drawing of the app's icon family (components/ownIconShapes.tsx), in the text color or one of the tab group colors
 *   `t::🌿`, `t:green:AB`       one emoji, or one or two letters on a small tile
 * The tab's or Favorite's site icon is never touched: it is what "Use the site's icon" goes back to, and what everything that reads it (the glow, extensions, the agent) keeps reading.
 */
export type OwnIconColor = Exclude<TabGroupColor, 'none'>;
export interface OwnIcon { kind: 'icon' | 'text'; color?: OwnIconColor; value: string }
export const OWN_ICON_COLORS: readonly OwnIconColor[] = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan', 'grey'];
export const OWN_ICON_MAX = 64;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const graphemes = (text: string): string[] => [...segmenter.segment(text)].map(part => part.segment);
const LETTER = /^[\p{L}\p{N}]\p{M}*$/u, PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3/u;
export const isEmoji = (text: string): boolean => PICTURE.test(text) && graphemes(text).length === 1;

/** What typed or pasted text can be worn as: one emoji, or one or two letters or digits (in capitals), else ''. */
export function wearableText(typed: string): string {
  const text = typed.trim(), parts = text.length <= 40 ? graphemes(text) : [];
  if (parts.length === 1 && isEmoji(parts[0])) return parts[0];
  return parts.length > 0 && parts.length <= 2 && parts.every(part => LETTER.test(part)) ? graphemes(text.toUpperCase()).slice(0, 2).join('') : '';
}

/** Reads a stored value; null for anything that is not one. A drawing this version does not know (saved by a newer one) still reads: the place that draws it falls back to the site's icon. */
export function parseOwnIcon(value: unknown): OwnIcon | null {
  if (typeof value !== 'string' || value.length > OWN_ICON_MAX) return null;
  const match = /^([it]):([a-z]*):(.+)$/su.exec(value);
  if (!match) return null;
  const [, kind, color, what] = match;
  if (color && !(OWN_ICON_COLORS as readonly string[]).includes(color)) return null;
  if (kind === 'i' ? !/^[a-z][a-z0-9-]{0,23}$/.test(what) : wearableText(what) !== what) return null;
  return { kind: kind === 'i' ? 'icon' : 'text', ...(color ? { color: color as OwnIconColor } : {}), value: what };
}
export const makeOwnIcon = (icon: OwnIcon): string => `${icon.kind === 'icon' ? 'i' : 't'}:${icon.color ?? ''}:${icon.value}`;
export const validOwnIcon = (value: unknown): value is string => parseOwnIcon(value) !== null;
/** What a tab or Favorite may hold: an own icon, or '' once the person went back to the site's. The '' stays there for sync: it is how another computer hears of it, where nothing at all only means that the computer it comes from has an Acira from before own icons. */
export const keptOwnIcon = (value: unknown): value is string => value === '' || validOwnIcon(value);

/** An own icon belongs to the pin: once a tab is no longer pinned (Unpin, a drag out of the pinned part, its folder unpinned) it wears its site's icon again. Run at the end of every action and on restore. */
export function settleOwnIcons(s: Pick<BrowserSnapshot, 'tabs' | 'tabGroups'>): void {
  for (const tab of s.tabs as TabSession[]) if (tab.ownIcon !== undefined && !(keptOwnIcon(tab.ownIcon) && tabIsPinned(s, tab))) delete tab.ownIcon;
}
