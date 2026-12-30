import type { BrowserAction } from './types';

/**
 * Actions the interface draws on the press frame (runtime/client.ts's optimistic path: the same reducer main runs, main's answer confirms it) so a theme's reveal starts
 * within a frame of the press:
 *  - a shop theme chosen, got or taken off: a settings change of only `template` and/or `themesOwned`;
 *  - one of your own looks put on or taken off (the Theme row, Made by you's Use, None over one of yours): a settings change that carries `template` and whose every key
 *    is one of LOOK_KEYS. The colour editor's own changes never carry `template`, so they stay out.
 * LOOK_KEYS is exactly the colour editor's list (runtime/ownThemes.ts OWN_THEME_KEYS plus template and ownColours; the team, 7 Dec: "exactly the look keys, nothing more").
 */
export const LOOK_KEYS: readonly string[] = ['template', 'ownColours', 'colorPreset', 'accentColor', 'browserTint', 'frameGradient', 'frameAngle', 'frameMaterial', 'frameGlow', 'glassOpacity', 'activeBorder', 'surfaceColor', 'sidebarColor', 'toolbarColor', 'tabColor'];
export function isThemeChoice(action: BrowserAction): boolean {
  if (action.type !== 'settings.update') return false;
  const keys = Object.keys(action.patch);
  if (!keys.length) return false;
  if (keys.every(key => key === 'template' || key === 'themesOwned')) return true;
  return keys.includes('template') && keys.every(key => LOOK_KEYS.includes(key));
}
