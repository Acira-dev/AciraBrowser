'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
/* What the agent kept for a removed browser profile, erased while no agent runs: it is switched off, not started yet, or the removal was cut off and this is the next start.
 * Only the store's own small file is loaded (agent-store.cjs), never the agent itself: nothing starts, nothing listens, nothing is sent. With a running agent agent-main.cjs eraseProfile does the same through it. */
const fs = require('node:fs');
const path = require('node:path');

/** Synchronous from start to end, so no agent can start in the middle of it. True: nothing is left. Throws when the store cannot be opened: the caller keeps the profile on its list. */
function eraseProfile({electron, profileId, createStore, log = () => {}}) {
  const dir = path.join(electron.app.getPath('userData'), 'acira-agent');
  if (!fs.existsSync(dir)) return true;
  const account = require('./cloud-auth.cjs').forgetAccountFiles(dir, profileId);
  if (!fs.existsSync(path.join(dir, 'agent.sqlite'))) return account;
  const make = createStore || require('./agent-store.cjs').createStore;
  const {createSecretBox} = require('./secret-box.cjs');
  /* a damaged database, or one of a newer Acira, is for the agent's own start to deal with (it keeps the old file and tells the person): not opened here */
  const store = make({dir, recoverCorrupt: false, fallbackToBackup: false, auditSeal: createSecretBox({safeStorage: electron.safeStorage}), log});
  try { return store.eraseProfile(profileId).left === 0 && account; } finally { store.close(); }
}

module.exports = {eraseProfile};
