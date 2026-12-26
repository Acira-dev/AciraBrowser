'use strict';
// The Electron fuses Acira ships. A fuse is a switch burned into the program file that no setting, environment variable or command
// line can flip back. Mac builds ship SHIPPED (packaging/macos/widevine.cjs FUSES; tests/windows-fuses.test.cjs keeps the two equal).
// Windows builds used to ship Electron's defaults, which leave ELECTRON_RUN_AS_NODE and NODE_OPTIONS working: anything that could
// start AciraBrowser.exe could run its own script inside it. They now ship WINDOWS, which is SHIPPED except three fuses, for now:
//   enableEmbeddedAsarIntegrityValidation, onlyLoadAppFromAsar: the package `npm run build:windows` makes (scripts/build-windows.mjs,
//     scripts/release-package.mjs) carries the app as a resources\app folder, not an app.asar. With these on, that program would refuse
//     to load it. The other Windows path, scripts/release.mjs through electron-builder, does ship an app.asar (packaging/electron-builder.json
//     "asar": true) and burns this same set (packaging/signing-config.cjs), so the two paths stay alike. Turning them on needs the
//     build:windows package to move to an asar first (and its qualification, installer payload check and differential updates with it).
//   enableNodeCliInspectArguments: the Windows qualification rigs that build-windows.mjs runs (qa/release-package-launch.mjs and the
//     others) drive the exact packaged program through Playwright, which attaches with --inspect. Turning it off needs those rigs to
//     drive a copy with only this fuse flipped back on, and the payload check to allow that one difference.
//   The Windows Widevine build (`npm run build:windows:widevine`) ships SHIPPED, because free EVS VMP-signs only that set: the rigs drive a twin
//   that carries WINDOWS, and a sealed copy of it (app.asar, its hash in the program, SHIPPED) ships (packaging/windows-widevine.cjs).
//   enableCookieEncryption is on, as on Mac: sign-ins are kept encrypted on disk with the Windows account key (DPAPI), the key that
//   desktop/browser-services/encryption-bootstrap.cjs commits before any website session. Cookies saved by an earlier build stay
//   readable (Chromium reads a plain row as before). Turning it off again later would lose the encrypted ones.
const SHIPPED = Object.freeze({
  runAsNode: false,
  enableCookieEncryption: true,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
  loadBrowserProcessSpecificV8Snapshot: false,
  grantFileProtocolExtraPrivileges: true,
});
// QA_WINDOWS: the OPEN variant for the qualification rigs and the folder package (npm run build:windows): ASAR checks off, --inspect on. Never the set a customer receives.
const QA_WINDOWS = Object.freeze({ ...SHIPPED, enableEmbeddedAsarIntegrityValidation: false, onlyLoadAppFromAsar: false, enableNodeCliInspectArguments: true });
// WINDOWS keeps its old meaning (the open set) for the folder-based build:windows twin and its rigs, which still drive the program with Playwright (--inspect) from a resources\app folder.
const WINDOWS = QA_WINDOWS;
// RELEASE_WINDOWS: what the electron-builder path (scripts/release.mjs, packaging/signing-config.cjs) burns by DEFAULT: ASAR integrity on, the app loaded only from app.asar, the Node CLI inspect switch off.
// The open set is asked for explicitly: ACIRA_FUSES=qa, or the QA build identity (ACIRA_BUILD_IDENTITY=qa). That is what a rig must pass to get a program it can attach to.
const RELEASE_WINDOWS = SHIPPED;
const windowsFor = (env = process.env) => (env.ACIRA_FUSES === 'qa' || env.ACIRA_BUILD_IDENTITY === 'qa' ? QA_WINDOWS : RELEASE_WINDOWS);
// electron-builder's name -> @electron/fuses option name
const ENUM = Object.freeze({
  runAsNode: 'RunAsNode',
  enableCookieEncryption: 'EnableCookieEncryption',
  enableNodeOptionsEnvironmentVariable: 'EnableNodeOptionsEnvironmentVariable',
  enableNodeCliInspectArguments: 'EnableNodeCliInspectArguments',
  enableEmbeddedAsarIntegrityValidation: 'EnableEmbeddedAsarIntegrityValidation',
  onlyLoadAppFromAsar: 'OnlyLoadAppFromAsar',
  loadBrowserProcessSpecificV8Snapshot: 'LoadBrowserProcessSpecificV8Snapshot',
  grantFileProtocolExtraPrivileges: 'GrantFileProtocolExtraPrivileges',
});
const forPlatform = platform => platform === 'win32' ? WINDOWS : SHIPPED;
/** The fuse wire burned into a program (an .exe, or a Mac .app bundle): {name: true|false} for every fuse in ENUM (null: not in this Electron). */
async function readFuses(program) {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const wire = await getCurrentFuseWire(program), out = {};
  for (const [name, key] of Object.entries(ENUM)) { const value = wire[FuseV1Options[key]]; out[name] = value === 49 ? true : value === 48 ? false : null; }
  return out;
}
/** Differences between a program's fuses and the set it must ship: [{fuse, expected, actual}], empty when the build is as intended. */
async function fuseProblems(program, expected) {
  const have = await readFuses(program);
  return Object.keys(expected).filter(name => have[name] !== expected[name]).map(fuse => ({ fuse, expected: expected[fuse], actual: have[fuse] }));
}
const describe = problems => problems.map(p => `${p.fuse} is ${p.actual === null ? 'missing' : p.actual ? 'on' : 'off'}, must be ${p.expected ? 'on' : 'off'}`).join('; ');
/**
 * U5 (RULED 10 Dec 2026 by the founder): the release gate. What a CUSTOMER artefact may never have, read from the finished program (readFuses' answer): the asar checks off (the app could be swapped for a
 * folder), the Node inspector switch on (a debugger in the main process can patch the decisions live), NODE_OPTIONS or ELECTRON_RUN_AS_NODE working (anything that starts the program runs its own script in it).
 * A fuse that is missing (null: this Electron does not have it, or the read failed) is a failure too: an unknown fuse is not a closed one. Empty = a customer may receive it.
 */
function customerFuseProblems(read) {
  const need = { enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, enableNodeCliInspectArguments: false, enableNodeOptionsEnvironmentVariable: false, runAsNode: false };
  if (!read || typeof read !== 'object') return ['the fuses of the program could not be read'];
  return Object.entries(need).filter(([name, want]) => read[name] !== want).map(([name, want]) => `fuse ${name} is ${read[name] === null || read[name] === undefined ? 'unknown' : read[name] ? 'ON' : 'OFF'}, a customer build needs it ${want ? 'ON' : 'OFF'}`);
}
/** Burns `set` into the program and reads it back; throws when the program does not carry exactly that set afterwards. */
async function burnFuses(program, set) {
  const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
  const config = { version: FuseVersion.V1 };
  for (const [name, value] of Object.entries(set)) config[FuseV1Options[ENUM[name]]] = value;
  await flipFuses(program, config);
  const problems = await fuseProblems(program, set);
  if (problems.length) throw new Error('The Electron fuses did not take: ' + describe(problems));
  return readFuses(program);
}
module.exports = { SHIPPED, WINDOWS, QA_WINDOWS, RELEASE_WINDOWS, windowsFor, ENUM, forPlatform, readFuses, fuseProblems, customerFuseProblems, describe, burnFuses };
