'use strict';
// Launch plan, sync: every section the service knows, in the order it syncs them. The real ones live in the main process and are built on the transfer feature (desktop/transfer/); the others are stubs that say
// "not available". `deps` is what main hands the transfer feature: { getState, commit, dispatch, database, stores, validateSettings, searchProvidersChoice, app, now }.
const { createBookmarksSection } = require('./bookmarks.cjs');
const { createSpacesSection } = require('./spaces.cjs');
const { createSettingsSection } = require('./settings.cjs');
const { createPermissionsSection } = require('./permissions.cjs');
const { createExtensionsSection } = require('./extensions.cjs');
const { createPasswordsSection } = require('./passwords.cjs');
const { createHistorySections } = require('./history.cjs');
const { createSigninsSection } = require('./signins.cjs');
const { createIdentitySection } = require('./identity.cjs');
const { createFavoritesSection, createFavoriteIconsSection, createCustomizeSection } = require('./renderer-sections.cjs');
const { createTabsSection } = require('./tabs.cjs');
const { createStubSections } = require('./stubs.cjs');

function createSections(deps) {
  const real = [
    createBookmarksSection(deps),
    createSpacesSection(deps),
    createSettingsSection(deps, 'look'),
    createSettingsSection(deps, 'settings'),
    createPermissionsSection(deps),
    createExtensionsSection(deps),
    createPasswordsSection(deps),
    ...createHistorySections(deps),   // what was deleted first (history-removed), then the visits
    createSigninsSection(deps),
    createIdentitySection(deps),
    createFavoritesSection(deps),
    createFavoriteIconsSection(deps), // after the tiles they belong to
    createCustomizeSection(deps),
    createTabsSection(deps),
  ];
  // a kind that is built is no longer a stub (the stub list is kept as it was)
  const built = new Set(real.map((section) => section.section));
  return [...real, ...createStubSections().filter((stub) => !built.has(stub.section))];
}

module.exports = { createSections };
