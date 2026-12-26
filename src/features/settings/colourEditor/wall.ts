import type { Settings } from '../../../runtime/types';
import { frameColours, isOwnFinish } from '../../../runtime/ownColours';

/** The desktop in Light (art lead, 7 Dec, Light premium C4): your colours themselves at full strength corner to corner (a ready colour: its accent and its tint), so
 *  the light window lifts off a field of your own colour as the dark one does in Dark; Dark keeps its deep desktop. */
export function wallOf(settings: Settings): string {
  const colours = isOwnFinish(settings) ? frameColours(settings) : [settings.accentColor, settings.browserTint].filter(Boolean);
  if (colours.length < 2) return `linear-gradient(135deg in oklch, ${colours[0]}, color-mix(in oklch, ${colours[0]} 78%, black))`;
  return `linear-gradient(135deg in oklch, ${colours.map((c, i) => `${c} ${Math.round((i / (colours.length - 1)) * 100)}%`).join(', ')})`;
}
