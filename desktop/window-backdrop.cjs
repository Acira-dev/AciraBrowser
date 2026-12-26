'use strict';
// Windows glass (14.12, Settings › Appearance › Windows glass): which Windows 11 system backdrop sits behind Acira's window, and the one
// place that asks the window for its material. Electron's documented window material call takes 'acrylic' (Desktop Acrylic: the
// default and the window everyone had before), 'mica' (Mica) and 'tabbed' (Mica Alt); each is Microsoft's documented
// DWMWA_SYSTEMBACKDROP_TYPE, Windows 11 22H2 (build 22621) and later, asked for only behind the `acrylic` check of windows-version.cjs
// (main.cjs `currentMaterial()`). Nothing else is ever asked of Windows: no injection, no undocumented composition attribute.
// Inside Acira the material stays named 'acrylic' for all three (data-material, the glass script, the caption's colour): every rule
// that means "a live Windows backdrop is behind the window" reads the same for Mica and Mica Alt, so the veil, the page card, the
// caption buttons and the unfocused solid finish behave exactly as with Acrylic. data-backdrop says which one, for pictures only.
// The choice is this computer's (transfer/inventory.cjs NEVER_SETTINGS): never synced or moved to a Mac or Linux profile.
// A window that never chose sends exactly the calls it sent before (tests/window-backdrop.test.cjs holds that, call for call).

const GLASS = Object.freeze(['acrylic', 'mica', 'tabbed']);

/** The setting's value as one of the three Electron names; anything else (a profile without the key, a damaged value) is acrylic. */
const windowGlass = value => GLASS.includes(value) ? value : 'acrylic';

/** The material half of what main.cjs's updateNativeAppearance did inline up to 14.11, with the chosen glass as an argument (main
 *  still sets the window's own colour right after it, as before): the material is asked for when it differs from what was last applied,
 *  and, for the Windows backdrop, when the chosen glass does while Windows' own Transparency effects are on (`systemOff` false). While
 *  they are off (or Energy saver, or high contrast) Windows draws a flat colour for every kind, so a change waits and is asked for the
 *  moment they come back (nativeTheme 'updated'). Focus asks nothing: Windows makes every kind flat in an inactive window and Acira
 *  paints its solid finish over it (data-window-active). */
function createWindowBackdrop({ platform = process.platform } = {}) {
  let applied, appliedGlass;
  return {
    get material() { return applied; },
    get glass() { return appliedGlass; },
    /** The window was created with this material and glass (platform.cjs materialOptions): the first apply asks for nothing new. */
    created(material, glass) { applied = material; appliedGlass = windowGlass(glass); },
    apply(window, { material, glass, systemOff = false, releaseBackdrop = false }) {
      const want = systemOff && appliedGlass ? appliedGlass : windowGlass(glass);
      if (applied !== material || (material === 'acrylic' && appliedGlass !== want)) {
        if (platform === 'darwin') window.setVibrancy(material === 'vibrancy' ? 'sidebar' : null);
        if (material === 'acrylic') window.setBackgroundMaterial?.(want);
        // 15: ONLY the maximized window beside an auto-hide taskbar (desktop/window-strip.cjs, main passes releaseBackdrop) gives its backdrop back to Windows when it goes solid;
        // every other way from glass to solid (Reduce transparency, high contrast, Energy saver, ACIRA_MATERIAL) asks for nothing, as in 14.11
        else if (releaseBackdrop === true && platform === 'win32' && applied === 'acrylic') window.setBackgroundMaterial?.('none');
        applied = material; if (material === 'acrylic') appliedGlass = want;
      }
    },
  };
}

/** What Settings' Windows glass row is told (the snapshot's `windowsGlass`): 'ready' on Windows 11 22H2 and later, where the three
 *  exist; 'windows-10' or 'windows-11' (21H2) below that, where the row is greyed with the version it needs; undefined anywhere else
 *  (a Mac, Linux: the row is not drawn there). Read from the build alone (windows-version.cjs). A test profile's ACIRA_WINDOWS_BUILD
 *  answers as that Windows on any system, so the Mac stand-in can show each state (windows-version.cjs overriddenBuild). */
function windowsGlassSupport({ release, platform = process.platform, env = process.env } = {}) {
  const version = require('./windows-version.cjs'), qa = version.overriddenBuild(env);
  if (platform !== 'win32' && qa === null) return undefined;
  /* a named object, never a spread list: `windowsBuild(release, platform)` takes the release first, so an absent release once handed 'win32' over as the release and every Windows 11 was told 'windows-10' */
  const build = qa ?? version.currentBuild({ ...(release === undefined ? {} : { release }), platform: 'win32', env: {} });
  if (version.supportsBackgroundMaterial(build)) return 'ready';
  return version.windowsFamily(build) === 'windows-11' ? 'windows-11' : 'windows-10';
}

module.exports = { GLASS, windowGlass, createWindowBackdrop, windowsGlassSupport };
