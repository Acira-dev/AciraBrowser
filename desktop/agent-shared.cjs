'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The browser's own modules the agent shares with it. In a packaged app the agent is a bundle of its own (desktop/agent/modules.cjs) and cannot reach the modules inside main.cjs
// by path, but these hold state the browser and the agent must SHARE (the request pipeline, the password vault, the debugger bookkeeping ...): the gate hands this table to the
// agent when it loads it, and the bundle's requires of these files are answered from it (scripts/desktop-bundle.mjs bundleAgent). In a source run the agent requires the files itself.
// Key = the file's path under desktop/. tests/agent-bundle-split.test.mjs fails when the agent reaches a browser module that is not listed here.
module.exports = {
  'account/account-crypto.cjs': () => require('./account/account-crypto.cjs'),
  'account/account-link.cjs': () => require('./account/account-link.cjs'),
  'app-icon-host.cjs': () => require('./app-icon-host.cjs'),
  'browser-services/bookmark-exchange.cjs': () => require('./browser-services/bookmark-exchange.cjs'),
  'browser-services/popup-policy.cjs': () => require('./browser-services/popup-policy.cjs'),
  'browser-services/update-hosts.cjs': () => require('./browser-services/update-hosts.cjs'),
  'feedback/contributor-key.cjs': () => require('./feedback/contributor-key.cjs'),
  'import-hub/import-snapshot.cjs': () => require('./import-hub/import-snapshot.cjs'),
  'insider/acira-signing.cjs': () => require('./insider/acira-signing.cjs'),
  'insider/insider-config.cjs': () => require('./insider/insider-config.cjs'),
  'insider/insider-store.cjs': () => require('./insider/insider-store.cjs'),
  'page-debugger.cjs': () => require('./page-debugger.cjs'),
  'page-drag.cjs': () => require('./page-drag.cjs'),
  'passwords/csv.cjs': () => require('./passwords/csv.cjs'),
  'passwords/csv-agent.cjs': () => require('./passwords/csv-agent.cjs'),
  'passwords/generator.cjs': () => require('./passwords/generator.cjs'),
  'passwords/index.cjs': () => require('./passwords/index.cjs'),
  'passwords/native-exports.cjs': () => require('./passwords/native-exports.cjs'),
  'passwords/origin-match.cjs': () => require('./passwords/origin-match.cjs'),
  'passwords/totp.cjs': () => require('./passwords/totp.cjs'),
  'passwords/vault.cjs': () => require('./passwords/vault.cjs'),
  'profile-picture.cjs': () => require('./profile-picture.cjs'),
  'shortcuts.cjs': () => require('./shortcuts.cjs'),
  'request-pipeline.cjs': () => require('./request-pipeline.cjs'),
  'tm.cjs': () => require('./tm.cjs'),
  'validation.cjs': () => require('./validation.cjs'),
  'windows-helper.cjs': () => require('./windows-helper.cjs')
};
