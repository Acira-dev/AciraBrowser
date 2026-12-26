'use strict';
// electron-builder afterPack hook of the Linux AppImage. The AppImage's AppRun starts <app folder>/<executableName>. This hook makes that name Acira's launcher
// (packaging/linux/acira-launcher.sh, which asks the system whether Chromium's page sandbox can start and tells the program when it cannot) and keeps the
// real Electron program beside it as <executableName>.bin. Electron's fuses are flipped here, on the real program, before it is renamed: electron-builder
// would flip them afterwards, on a name that is now the launcher.
const fs = require('node:fs');
const path = require('node:path');

const REAL_SUFFIX = '.bin';
const LAUNCHER = path.join(__dirname, 'acira-launcher.sh');

async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;
  const { packager, appOutDir } = context;
  const exe = path.join(appOutDir, packager.executableName);
  const real = exe + REAL_SUFFIX;
  if (!fs.existsSync(exe)) throw new Error('The Electron program ' + exe + ' is missing; the Linux launcher cannot be put in front of it.');
  if (fs.existsSync(real)) throw new Error(real + ' exists already.');
  const fuses = packager.config.electronFuses;
  if (fuses) {
    await packager.addElectronFuses(context, await packager.generateFuseConfig(fuses));
    packager.config.electronFuses = null; // done, on the real program; electron-builder must not flip the launcher
  }
  fs.renameSync(exe, real);
  fs.copyFileSync(LAUNCHER, exe);
  fs.chmodSync(exe, 0o755);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.REAL_SUFFIX = REAL_SUFFIX;
module.exports.LAUNCHER = LAUNCHER;
