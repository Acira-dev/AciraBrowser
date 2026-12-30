import { useSyncExternalStore } from 'react';
import type { BrowserAction, BrowserSnapshot, Settings } from '../../../runtime/types';
import { ownThemePatch, type OwnTheme } from '../../../runtime/ownThemes';
import { shineLayer } from '../../../ui/frameField';
import { OWN_FINISH } from '../../../runtime/ownColours';
import { frameChromeOf, studyFinish } from '../../../ui/theme';
import { openSettings } from '../../../ui/settingsView';

/**
 * Your own themes in the interface (b149), shared by the colour editor, the Theme row and the shop's Made by you:
 * - the theme being EDITED in this window (the shop's Edit, or the theme the editor found in use): its name stays on the editor's plate while you change the
 *   look, and Save changes puts the new look into it. Kept for this window only, never saved.
 * - a theme's small picture: its frame as the window paints it (its colours at the frame's own tone for the mode, corner to corner, Glossy's shine), no picture.
 */
let editing: string | null = null;
const listeners = new Set<() => void>();
export const editingTheme = {
  get: () => editing,
  set: (id: string | null) => { if (id === editing) return; editing = id; listeners.forEach(l => l()); },
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
};

/** Is the window's own surface dark now (`.app[data-appearance]`)? Followed, so a picture drawn in the mode re-draws when the window changes mode: read once
 *  during a render it was the mode BEFORE that render's own change (found 7 Dec: Made by you's cards stayed Light after Light then Dark). */
const appDark = () => typeof document !== 'undefined' && document.querySelector('.app')?.getAttribute('data-appearance') === 'dark';
const watchAppearance = (changed: () => void) => {
  const app = typeof document !== 'undefined' ? document.querySelector('.app') : null; if (!app) return () => {};
  const watch = new MutationObserver(changed); watch.observe(app, { attributes: true, attributeFilter: ['data-appearance'] });
  return () => watch.disconnect();
};
export const useAppDark = (): boolean => useSyncExternalStore(watchAppearance, appDark, () => false);

/** Where Settings opens for the editor: its first step, Color, which lands right under its preview (the preview stays in view at the top). 14.11: not
 *  'appearance-mode' any more, which is now Acira's own Light or dark, the row under the editor. */
const EDITOR = 'glass-finish';

/** The shop's Edit: the theme goes on, the editor knows it is editing it, and Settings opens on the editor. */
export function editOwnTheme(state: BrowserSnapshot, dispatch: (action: BrowserAction) => void, theme: OwnTheme) {
  dispatch({ type: 'settings.update', patch: ownThemePatch(state.settings, theme) } as BrowserAction);
  editingTheme.set(theme.id);
  openSettings(state, dispatch, { section: 'Appearance', setting: EDITOR });
}

/** The shop's Create your own: Settings opens on the colour editor with nothing being edited (Save as theme makes a new one). */
export function openColourEditor(state: BrowserSnapshot, dispatch: (action: BrowserAction) => void) {
  editingTheme.set(null);
  openSettings(state, dispatch, { section: 'Appearance', setting: EDITOR });
}

/** Made by you's card is a plate of the theme itself (art lead, 7 Dec, Light premium C1): the field its frame paints in the current appearance (tint, gradient,
 *  Glossy's shine), and the tone of that field, so the name and the buttons on it take light ink on a dark field and dark ink on a light one. */
export function ownThemePlate(s: Settings, theme: OwnTheme, dark: boolean): { field: string; tone: 'light' | 'dark' } {
  const tokens = studyFinish({ ...s, ...ownThemePatch(s, theme) } as Settings, dark, false, false) as Record<string, string>;
  const field = tokens['--frame-solid'] ?? `rgb(${tokens['--sidebar-rgb']})`;
  const [r, g, b] = String(tokens['--sidebar-ink-rgb'] ?? '').trim().split(/[\s,]+/).map(Number);
  // the frame's own ink is light on a dark field
  return { field, tone: Number.isFinite(b) && .2126 * r + .7152 * g + .0722 * b > 140 ? 'dark' : 'light' };
}

/** A theme's small picture as a CSS background: its colours themselves corner to corner (a ready colour: its own two tones), and its material: Glossy's shine
 *  from the top, Glass a faint light along its upper edge, Matte nothing. */
export function ownThemeFill(theme: OwnTheme, dark: boolean): string {
  const look = theme.look;
  if (look.colorPreset !== OWN_FINISH) { const a = frameChromeOf({ colorPreset: look.colorPreset, browserTint: look.browserTint } as Pick<Settings, 'colorPreset' | 'browserTint'>, false), b = frameChromeOf({ colorPreset: look.colorPreset, browserTint: look.browserTint } as Pick<Settings, 'colorPreset' | 'browserTint'>, true); return `linear-gradient(135deg, ${a} 50%, ${b} 50%)`; }
  const colours = [look.browserTint, ...(look.frameGradient ?? [])];
  const field = colours.length > 1 ? `linear-gradient(${look.frameAngle ?? 135}deg in oklch, ${colours.map((c, i) => `${c} ${Math.round((i / (colours.length - 1)) * 100)}%`).join(', ')})` : `linear-gradient(${colours[0]}, ${colours[0]})`;
  const material = look.frameMaterial === 'glossy' ? `${shineLayer(dark)}, ` : look.frameMaterial === 'matte' ? '' : 'linear-gradient(180deg, rgb(255 255 255 / .22), rgb(255 255 255 / 0) 45%), ';
  return material + field;
}
