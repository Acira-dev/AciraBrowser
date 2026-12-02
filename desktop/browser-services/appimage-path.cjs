'use strict';
/* Linux: the path a person starts Acira from keeps starting it after an update (14.8, a tester's report: after every update the menu entry named a
 * file that was gone).
 *
 * electron-updater's AppImage step (AppImageUpdater.doInstall) removes the running file and, when its NAME holds a version number and differs from
 * the downloaded file's, saves the new one under the downloaded file's name: AciraBrowser-<new version>-linux-x86_64.AppImage beside where the old
 * one was. A menu entry, launcher, script or autostart line that named the old file then names nothing. Acira's own setup installs to
 * AciraBrowser.AppImage (packaging/linux/install-acira-linux.py), which holds no version and was always kept; a file placed by hand was not.
 *
 * keepAppImageName: the same name is kept. A link from the old name instead would last one update (the next one removes what it points at). The price:
 * a file named by hand with a version keeps saying that version.
 *
 * mendRenamedAppImage: the update INTO the first build with this file is run by the OLD build, which still renames. At that first start the old name
 * becomes a link to the new file, which keeps its name from then on. */
const fs = require('node:fs'), path = require('node:path');

const VERSIONED = /\d+\.\d+\.\d+/; // what the library calls a name with a version

/** Wraps the updater's install step: the downloaded file is given the running file's name, inside the updater's own cache, just before the library
 *  installs it, which is the library's own rule for keeping a name. True when wrapped. */
function keepAppImageName(updater, { env = process.env, fileSystem = fs, log = () => {} } = {}) {
  const install = updater?.doInstall;
  if (typeof install !== 'function') return false;
  updater.doInstall = function (options) {
    const running = env.APPIMAGE, downloaded = this.installerPath;
    if (!running || !path.isAbsolute(running) || !downloaded || path.basename(downloaded) === path.basename(running) || !VERSIONED.test(path.basename(running)))
      return install.call(this, options);
    const kept = path.join(path.dirname(downloaded), path.basename(running));
    if (path.resolve(kept) === path.resolve(running)) return install.call(this, options); // running out of the cache itself: nothing of it is touched
    try { fileSystem.renameSync(downloaded, kept); }
    catch (error) { log('The update keeps the library’s file name: ' + String(error?.code || error)); return install.call(this, options); }
    Object.defineProperty(this, 'installerPath', { configurable: true, get: () => kept });
    try { return install.call(this, options); }
    finally {
      delete this.installerPath;
      // still in the cache: the install did not take it, so the cache gets its own name back
      try { if (fileSystem.existsSync(kept)) fileSystem.renameSync(kept, downloaded); } catch { /* the next check downloads it again */ }
    }
  };
  return true;
}

/** After an update run by an older build: when Acira's own updater was installing THIS version over the one that ran last (updater.json's attempt),
 *  and the running file has this release's own name, the previous release's name beside it becomes a link to it, if nothing at all is there. No menu
 *  entry is read or written. Returns the link made, or null. */
function mendRenamedAppImage({ file, version, saved, fileSystem = fs }) {
  const from = saved?.lastRunVersion, attempt = saved?.attempt;
  if (!file || !path.isAbsolute(file) || typeof from !== 'string' || !from || from === version || attempt?.from !== from || attempt?.to !== version) return null;
  const name = path.basename(file), match = /^AciraBrowser-(.+)-linux-(x86_64|arm64)\.AppImage$/.exec(name);
  if (!match || match[1] !== version || !/^[0-9A-Za-z.-]+$/.test(from)) return null;
  const old = path.join(path.dirname(file), `AciraBrowser-${from}-linux-${match[2]}.AppImage`);
  try { fileSystem.lstatSync(old); return null; } // a file, a folder or a link, working or not: left as it is
  catch (error) { if (error?.code !== 'ENOENT') return null; }
  try { fileSystem.symlinkSync(name, old); return old; } catch { return null; }
}

module.exports = { keepAppImageName, mendRenamedAppImage };
