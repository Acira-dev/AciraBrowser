import './faces.css';

/**
 * One display face per theme, for the theme's own name only (the art lead's THEME-DESIGN-STUDY-2, 1c): in the shop (card, hero, details heading), in the new tab's credit, and on
 * the saved share picture; never in the interface (tabs, menus, Settings, buttons, the theme's line and sentences stay Inter). Each face is an open-licence (SIL OFL 1.1) Latin woff2
 * bundled beside its licence (src/templates/faces/), declared in faces.css and fetched only when a name is drawn in it (a declared face downloads on first use), never at start.
 * A face that has not arrived yet is drawn in Acira's own type (font-display: swap), so nothing waits on it.
 */
/** The face of each theme (files and sources: faces.css, THIRD_PARTY_NOTICES.md). `weight` for the name everywhere; `card` where the card's 16/24 needs more than the name's weight (none needs it now). Neon Coast's face exists only at 400; Signal Teal's is at 400 (at 500 it was the loudest name on the page). */
export const FACES: Record<string, { family: string; weight: 400 | 500; card?: 400 | 500 }> = {
  'neon-coast': { family: 'Acira Theme Neon Coast', weight: 400 },
  'rain-neon': { family: 'Acira Theme Rain Neon', weight: 500 },
  'gilded-wilds': { family: 'Acira Theme Gilded Wilds', weight: 500 },
  'quiet-overgrowth': { family: 'Acira Theme Quiet Overgrowth', weight: 500 },
  'signal-teal': { family: 'Acira Theme Signal Teal', weight: 400 },
  'windfield': { family: 'Acira Theme Windfield', weight: 500 },
  'halftone-loop': { family: 'Acira Theme Halftone Loop', weight: 500 },
  'megalight': { family: 'Acira Theme Megalight', weight: 500 },
};
/** The CSS a theme's name is drawn with (its face, then Acira's own type), or nothing for a name with no face. */
export function nameFace(theme: string, where: 'card' | 'name' = 'name'): { fontFamily: string; fontWeight: number } | undefined {
  const f = FACES[theme]; return f ? { fontFamily: `'${f.family}', var(--font-ui, 'Inter'), sans-serif`, fontWeight: where === 'card' ? f.card ?? f.weight : f.weight } : undefined;
}
/** For a canvas (the share picture): the face made ready first, so the picture is drawn in it; Acira's type when it cannot be. */
export async function faceReady(theme: string, px: number): Promise<string> {
  const f = FACES[theme]; if (!f) return '';
  try { await document.fonts.load(`${f.weight} ${px}px '${f.family}'`); } catch { /* drawn in Acira's type */ }
  return `${f.weight} ${px}px '${f.family}', ${getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'system-ui'}, sans-serif`;
}
