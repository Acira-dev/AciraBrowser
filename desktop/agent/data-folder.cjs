'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// MCP6: which folder is THIS build's own main data folder (the one the browser opens when nothing redirects it), so the agent can tell "the person's main
// profile" from a second profile / a test profile started with another data folder (the discovery file for outside apps is the person's HOME file only for the main one).
// The browser decides it in desktop/main.cjs (`app.setPath('userData', ACIRA_BROWSER_TEST_DATA || appData/<dataFolder>)`) with desktop/build-identity.cjs, which READS the
// package.json beside the running app (never require()d) and is not one of the browser modules the agent may require. This is the same three-way rule on the same file:
//   real (no marker)               -> AciraBrowser
//   `aciraIdentity: "qa"`          -> AciraBrowserQA
//   `aciraIdentity: "test"` + a valid productName other than "Acira Browser" -> that productName
// tests/agent/data-folder.test.cjs compares it with build-identity.cjs for the three identities, so the two cannot drift apart silently.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function dataFolderOf(pkg) {
  const p = pkg && typeof pkg === 'object' ? pkg : {};
  const named = typeof p.productName === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,58}[A-Za-z0-9]$/.test(p.productName) && p.productName !== 'Acira Browser';
  if (p.aciraIdentity === 'test' && named) return p.productName;
  return p.aciraIdentity === 'qa' ? 'AciraBrowserQA' : 'AciraBrowser';
}

/** 14.10: paths of the platform asked about (a Windows profile checked on a Mac or Linux machine, as the tests do, used the host's path rules and never matched). */
const pathOf = platform => (platform === 'win32' ? path.win32 : path);
const same = (a, b, platform) => { const n = s => pathOf(platform).resolve(String(s)).replace(/[\\/]+$/, ''); return platform === 'linux' ? n(a) === n(b) : n(a).toLowerCase() === n(b).toLowerCase(); };

/** The operating system's own application-data folder for this person: where an installed app's default data folder lives. A redirected one (APPDATA pointed into a test profile) is not it. */
function systemAppData({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'win32') return path.win32.join(home, 'AppData', 'Roaming');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  return env.XDG_CONFIG_HOME || path.join(home, '.config');
}

/**
 * The main user-data folder of this running build, or undefined when it cannot be known: its package.json cannot be read, or appData is NOT the operating system's own application-data folder
 * (a test harness that redirects APPDATA to a disposable profile must never be taken for the person's main profile, whose discovery file is the person's HOME file). The caller treats undefined as
 * "no folder counts as main".
 */
function mainUserData({ appData, appPath, readFile = file => fs.readFileSync(file, 'utf8'), platform = process.platform, home = os.homedir(), env = process.env, anyAppData = false } = {}) {
  if (!appData || !appPath) return undefined;
  if (!anyAppData && !same(appData, systemAppData({ platform, home, env }), platform)) return undefined;
  try {
    return pathOf(platform).join(appData, dataFolderOf(JSON.parse(readFile(path.join(appPath, 'package.json')))));
  } catch {
    return undefined;
  }
}

module.exports = { dataFolderOf, mainUserData, systemAppData };
