'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// electron-builder afterPack hook of the Acira Agentic installer. electron-builder signs the program, the top-level dlls and what is under resources/app.asar.unpacked, but NOT the programs this
// project ships as extraResources: resources/acira-verify.exe (the installer's integrity helper, compiled from packaging/installer/AciraVerify.cs) would stay unsigned in a signed release and
// Windows would flag it by itself. So the hook signs it through electron-builder's own signer (WinPackager.signIf: the same certificate, publisher and timestamp settings as everything else; a
// no-op when no certificate is configured). Third-party programs (tor.exe, lyrebird.exe, conjure-client.exe) keep their own signatures.
const fs = require('node:fs');
const path = require('node:path');

const OWN_PROGRAMS = ['acira-verify.exe'];

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32' || !context.packager || typeof context.packager.signIf !== 'function') return;
  for (const name of OWN_PROGRAMS) {
    const file = path.join(context.appOutDir, 'resources', name);
    if (fs.existsSync(file)) await context.packager.signIf(file);
  }
};
exports.OWN_PROGRAMS = OWN_PROGRAMS;
