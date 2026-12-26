/** "Hide until needed" (UF-008) was a renderer-only localStorage flag. R3-68 retired it: Seamless is that, for both edges, and a
 * setting every window and every restart agrees on. This is what is left of it: read the old flag once, clear it, and let the
 * caller turn it into the Seamless default (runtime/windowView.ts `migrateAutoHide`). */
const KEY = 'acira-autohide-toolbar';

/** True when the old flag was on. Reading it removes it, so the migration happens once however many windows start. */
export function consumeLegacyAutoHide(): boolean {
  try {
    const was = localStorage.getItem(KEY) === '1';
    if (localStorage.getItem(KEY) !== null) localStorage.removeItem(KEY);
    return was;
  } catch { return false; }
}

/** The first-run tip for Seamless is shown once per profile. */
const TIP = 'acira-seamless-tip';
export function seamlessTipSeen(profileId: string): boolean {
  try { return localStorage.getItem(`${TIP}:${profileId}`) === '1'; } catch { return true; }
}
export function rememberSeamlessTip(profileId: string): void {
  try { localStorage.setItem(`${TIP}:${profileId}`, '1'); } catch { /* the tip may show again; harmless */ }
}

/** The line that follows turning on Settings › Appearance › Layout › Hide the toolbar is shown once per profile, like Seamless's. */
const HIDE_TIP = 'acira-hide-toolbar-tip';
export function hideToolbarTipSeen(profileId: string): boolean {
  try { return localStorage.getItem(`${HIDE_TIP}:${profileId}`) === '1'; } catch { return true; }
}
export function rememberHideToolbarTip(profileId: string): void {
  try { localStorage.setItem(`${HIDE_TIP}:${profileId}`, '1'); } catch { /* the line may show again; harmless */ }
}

/** Beta 14 T: with "Show the hidden sidebar when the mouse touches" set to Never, one small line says which shortcut brings the sidebar back, once per profile (nobody loses their sidebar). */
const REVEAL_TIP = 'acira-sidebar-reveal-never-tip';
export function revealNeverTipSeen(profileId: string): boolean {
  try { return localStorage.getItem(`${REVEAL_TIP}:${profileId}`) === '1'; } catch { return true; }
}
export function rememberRevealNeverTip(profileId: string): void {
  try { localStorage.setItem(`${REVEAL_TIP}:${profileId}`, '1'); } catch { /* the line may show again; harmless */ }
}


/** Linux (14.9): the strip with the window buttons hides at rest; the one plain line that says where it went is shown once per profile, like Hide the toolbar's. */
const STRIP_TIP = 'acira-window-strip-tip';
export function stripTipSeen(profileId: string): boolean {
  try { return localStorage.getItem(`${STRIP_TIP}:${profileId}`) === '1'; } catch { return true; }
}
export function rememberStripTip(profileId: string): void {
  try { localStorage.setItem(`${STRIP_TIP}:${profileId}`, '1'); } catch { /* the line may show again; harmless */ }
}
