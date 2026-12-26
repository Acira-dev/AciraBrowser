'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The one place the agent layer asks "which picture is Acira's own icon?" The answer is the file the browser's own windows use
// (main.cjs: `icon: path.join(dist,'app-icon.png')`): never a second copy of the image.
//
// Why it matters: started from a source checkout the app runs inside the unbranded Electron development binary, so wherever the
// operating system falls back to the program's own icon or name it would show the Electron atom and the word "Electron":
//   macOS   the Dock icon (the browser sets none), and the About panel (it uses the Dock icon);
//   Windows notifications (toasts) and Task Manager (the binary's resources: scripts/agent-brand.mjs, `npm run agent:brand`).
// A packaged build carries the real icon and name, so nothing here runs when `app.isPackaged`.
const path = require('node:path');
const fs = require('node:fs');

const APP_ICON = path.join(__dirname, '..', '..', 'dist', 'app-icon.png');

/** The browser's own app icon file. */
function appIconFile() { return APP_ICON; }

/** The file when it exists (a Notification or window must not be given a missing path), else undefined. */
function existingIcon(file = APP_ICON, exists = fs.existsSync) {
  try { return typeof file === 'string' && file && exists(file) ? file : undefined; } catch { return undefined; }
}

/**
 * Unpackaged run on macOS: the Dock shows the Acira icon instead of Electron's atom. Does nothing when packaged or on any other
 * platform (Windows takes the icon from each window; Linux from each window). Never throws.
 * @returns {'dock'|'skipped'|'failed'}
 */
function applyDevIcon({ app, platform = process.platform, iconFile = APP_ICON, exists = fs.existsSync, log = () => {} } = {}) {
  try {
    if (platform !== 'darwin' || !app || app.isPackaged) return 'skipped';
    const file = existingIcon(iconFile, exists);
    if (!file || !app.dock || typeof app.dock.setIcon !== 'function') return 'skipped';
    app.dock.setIcon(file);
    return 'dock';
  } catch (error) { try { log('dock icon failed:', error && error.message); } catch { /* logging must not throw */ } return 'failed'; }
}

/**
 * The ONE answer to "which icon does a window I create wear?" Every window the agent layer (or any module that cannot reach main.cjs's own
 * appIconPath) makes passes `...windowIconOption()`: the picture the browser's own windows wear right now (the season icon when one is applied,
 * app-icon-host.cjs `currentIcon`), else dist/app-icon.png. A window left without one falls back to the program's own icon, which in a source
 * checkout started on the stock Electron binary is the Electron atom (taskbar button, Alt+Tab, title bar). tests/agent-shell/window-icon.test.cjs
 * fails if a window is created without this.
 */
function windowIcon({ current = () => { try { return require('../app-icon-host.cjs').currentIcon(); } catch { return null; } }, exists = fs.existsSync } = {}) {
  return existingIcon(current() || undefined, exists) || existingIcon(APP_ICON, exists);
}
/** `{ icon }` for a window's constructor options, or `{}` when no picture exists (never a missing path). */
function windowIconOption(opts) { const icon = windowIcon(opts); return icon ? { icon } : {}; }

module.exports = { APP_ICON, appIconFile, existingIcon, applyDevIcon, windowIcon, windowIconOption };
