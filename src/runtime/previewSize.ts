import type { Settings } from './types';

/** The size of the link preview (15.1) belongs to the profile that chose it: Small, Medium or Large, and the size its edge was dragged to while there is one. A profile that never chose follows the setting all profiles share. */
export interface PreviewChoice { size: 'small' | 'medium' | 'large'; own?: { w: number; h: number } }
const NAMES: readonly unknown[] = ['small', 'medium', 'large'];
const share = (value: unknown) => typeof value === 'number' && value >= .05 && value <= 1;
const ownOf = (value: unknown): PreviewChoice['own'] | undefined => { const own = value as { w: number; h: number } | null | undefined; return own && typeof own === 'object' && share(own.w) && share(own.h) ? { w: own.w, h: own.h } : undefined; };

/** The size as it was saved: anything that is not one of the three names is Medium, and an own size that is not two shares of the page area is dropped. */
export function cleanPreviewSize(settings: Settings): void {
  if (!NAMES.includes(settings.linkPreviewSize)) settings.linkPreviewSize = 'medium';
  const own = settings.linkPreviewOwn;
  if (own === undefined || own === null) return;
  if (!ownOf(own)) delete settings.linkPreviewOwn;
}
/** A profile's own choice as it was saved, or undefined. */
export function cleanPreviewChoice(value: unknown): PreviewChoice | undefined {
  if (!value || typeof value !== 'object' || !NAMES.includes((value as PreviewChoice).size)) return undefined;
  const own = ownOf((value as PreviewChoice).own);
  return { size: (value as PreviewChoice).size, ...(own ? { own } : {}) };
}
/** The settings with a profile's own choice on top. */
export function withPreviewChoice<T extends Pick<Settings, 'linkPreviewSize' | 'linkPreviewOwn'>>(settings: T, choice: PreviewChoice | undefined): T {
  if (!choice) return settings;
  const next = { ...settings, linkPreviewSize: choice.size };
  if (choice.own) next.linkPreviewOwn = choice.own; else delete next.linkPreviewOwn;
  return next;
}
/** A change of the settings made in a window of `profile`: the preview's size is taken out of it and returned as that profile's own choice. A private window has settings of its own already, which go with it. */
export function takePreviewChoice(profile: { private?: boolean; settings?: { preview?: PreviewChoice } } | undefined, shared: Settings, patch: Partial<Settings>): { rest: Partial<Settings>; choice?: PreviewChoice } {
  if (!profile || profile.private || !('linkPreviewSize' in patch || 'linkPreviewOwn' in patch)) return { rest: patch };
  const { linkPreviewSize: size, linkPreviewOwn: own, ...rest } = patch, now = profile.settings?.preview ?? { size: shared.linkPreviewSize ?? 'medium', own: shared.linkPreviewOwn ?? undefined };
  return { rest, choice: cleanPreviewChoice({ size: NAMES.includes(size) ? size : now.size, own: 'linkPreviewOwn' in patch ? own : now.own }) };
}
