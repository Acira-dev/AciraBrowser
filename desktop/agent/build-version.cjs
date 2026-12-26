'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The agentic build's own number, kept OUT of package.json's `version` so that the browser's source stays upstream's (and merges cleanly): package.json carries the browser release
// this build is based on (0.1.0-beta.14.1) and the user agent a website sees says exactly that (browser-services/user-agent.cjs: `AciraBrowser/<that version>`), never an agentic number.
// The number (desktop/agent/build-number.json, set by hand) is used only by the packager (it stamps `<release>-agentic.<n>` into the installed app's version, so the updater can order
// builds of the same release), by About and by the identity checks. Nothing here is sent to a website.
const NUMBER = require('./build-number.json').agenticBuild;
const SUFFIX = /-agentic\.\d+$/;

/** `<browser release>-agentic.<n>`; a version that already carries the suffix is returned as it is. */
function agenticVersion(release, number = NUMBER) {
  const base = String(release || '');
  if (!base || SUFFIX.test(base)) return base;
  return Number.isInteger(number) && number > 0 ? `${base}-agentic.${number}` : base;
}

/** The browser release without our suffix: what a website may be told. */
function browserRelease(version) { return String(version || '').replace(SUFFIX, ''); }

module.exports = { agenticVersion, browserRelease, AGENTIC_BUILD: NUMBER };
