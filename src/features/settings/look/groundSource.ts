import type { Settings } from '../../../runtime/types';
import { frameColours } from '../../../runtime/ownColours';

/* ONE place for what the pages' ground takes its colours from (GROUND-RULE-2, 24 Dec). In this order: the person's own colours (the frame's own: frameColours, the main colour plus up to three more;
 * two or more are a gradient, one is its own soft field), else a theme's picture, else nothing (plain glass, or the plain ground). A new source (the person's picture) is added HERE and is
 * handed to Ground as one of its three inputs; PageGround and Ground stay as they are. Never a painting, a photo or a profile picture of the New Tab. */
export interface GroundSource { gradient?: string[]; colour?: string; picture?: string }

/** `themePicture`: the picture of the theme that is on (its day picture in Light), if any. */
export function groundSource(s: Pick<Settings, 'colorPreset' | 'browserTint' | 'frameGradient'> & Partial<Pick<Settings, 'colourSource' | 'template'>>, themePicture: () => string | undefined): GroundSource {
  // 24 Dec, the Colors row (runtime/ownColours.ts): Off is no field anywhere, a theme's picture included; From my picture's colours are in the own fields already
  if (s.colourSource === 'off') return {};
  const colours = frameColours(s);
  if (colours.length >= 2) return { gradient: colours };
  if (colours.length === 1) return { colour: colours[0] };
  const picture = themePicture();
  return picture ? { picture } : {};
}
