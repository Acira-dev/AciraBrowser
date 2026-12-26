import type { Settings } from '../runtime/types';

/**
 * A theme worn for a moment (the shop's Try, 8 Dec): the settings it would set, held ONLY here, in the interface. App lays it over the state it draws; it is never
 * dispatched, never written to settings, and main never sees it, so a crash or a closed window leaves the person's look exactly as it was. `base` is the theme in
 * use when the preview began (the shop's buttons read it, not the preview).
 */
export interface ThemePreview { name: string; settings: Partial<Settings>; base: string; /** the person's own dials when the preview began: the shop writes from these, never from the drawn state */ baseTweaks: Settings['themeTweaks'] }
let current: ThemePreview | null = null;
const listeners = new Set<() => void>();
export const themePreview = (): ThemePreview | null => current;
export function setThemePreview(next: ThemePreview | null): void { if (next === current) return; current = next; listeners.forEach(fn => fn()); }
export function subscribeThemePreview(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
