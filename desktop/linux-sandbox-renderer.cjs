'use strict';
/* Linux started without Chromium's sandbox (--no-sandbox: the AppImage's own menu entry, a system without user namespaces): Electron then runs every page and worker in its unsandboxed
   renderer, where the extension functions Acira adds in a preload (chrome.tabs.create, chrome.windows, ...) never appear in an extension's popup or worker, so it could not open its
   sign-in page. `--enable-sandbox` is Electron's own switch, handed on to every child process: it keeps the sandboxed renderer, as on Mac and Windows. It does not turn Chromium's system
   sandbox back on (--no-sandbox still decides that), so an Acira that needs the flag to start still starts. Every view of Acira's own is sandboxed already. */
function keepSandboxedRenderers(app, platform = process.platform) {
  if (platform !== 'linux' || !app.commandLine.hasSwitch('no-sandbox')) return false;
  app.commandLine.appendSwitch('enable-sandbox');
  return true;
}
/** True when this Linux run has Chromium's page sandbox off: the launcher (packaging/linux/acira-launcher.sh) passed --no-sandbox because the system cannot start it, or the
 *  person did. Settings > Protection then says so, once and plainly. Never true on Mac or Windows. */
function pageSandboxOff(app, platform = process.platform, env = process.env) {
  if (platform !== 'linux') return false;
  return Boolean(app && app.commandLine && app.commandLine.hasSwitch('no-sandbox')) || Boolean(env && env.ELECTRON_DISABLE_SANDBOX);
}
module.exports = { keepSandboxedRenderers, pageSandboxOff };
