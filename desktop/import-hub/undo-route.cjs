'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Which importer takes a batch back. The browser's own Undo knows nothing of what the agent's import hub did beyond the browser state (cookies, saved logins,
// added search engines), so a batch the hub made (marked `importHub`, importer.cjs) goes back through the hub's importer. Every other batch stays with the
// browser's importer, and the hub's one is then never made: with no hub batch the browser behaves as it does without the agent.
/** @param {string} id @param {{imports(profileId: string): any[]}} database @param {{browserProfiles?: {id: string}[]}} state */
const madeByHub = (id, database, state) => (state.browserProfiles || []).some(profile => database.imports(profile.id).some(batch => batch && batch.id === id && batch.importHub === true));
module.exports = { madeByHub };
