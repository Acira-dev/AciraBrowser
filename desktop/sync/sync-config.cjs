'use strict';
// Launch plan, sync: the compile-time switch. A shipped build has sync OFF: no service starts, no timer runs, no request is made, no row appears in any menu. Turning it on later is
// ONE line (SYNC_ENABLED = true), nothing else. Sync also needs accounts (desktop/account/): without a signed-in account there is no session and so nothing to send.
// A test profile (ACIRA_BROWSER_TEST_DATA) never uses what is written here: only what QA names itself,
//   ACIRA_SYNC_ENABLED=1   turns sync on for that run (the account variables then say where the service is; sync talks to the account's own service address).
// The variable is listed among the test hooks a real build drops (desktop/test-hooks.cjs HOOK_ENV).
const SYNC_ENABLED = false;

// Round 4 (S2): three kinds of thing have a switch of their own, all OFF in a shipped build. While one is false its section is "not available": it is never read, never sent, never applied and has no row.
//   FAVORITES_SYNC_ENABLED   the sidebar Favorites (the interface's own storage, reached through the renderer bridge: desktop/sync/renderer-bridge.cjs)
//   CUSTOMIZE_SYNC_ENABLED   the portable layouts of Customize (toolbar, menu, sidebar sections, New Tab page): same bridge
//   TABS_SYNC_ENABLED        each computer's own list of open tabs, shown read-only on the other computers (History and the tab viewer)
// A test profile follows its own variable alone (ACIRA_SYNC_FAVORITES=1, ACIRA_SYNC_CUSTOMIZE=1, ACIRA_SYNC_TABS=1); the three are listed among the test hooks a real build drops (HOOK_ENV).
const FAVORITES_SYNC_ENABLED = false;
const CUSTOMIZE_SYNC_ENABLED = false;
const TABS_SYNC_ENABLED = false;

/** Is sync on for this run? A test profile follows ACIRA_SYNC_ENABLED alone; every other run follows the shipped switch (so a stray variable does nothing there). */
function syncEnabled(env = process.env, shipped = SYNC_ENABLED) {
  if (env && env.ACIRA_BROWSER_TEST_DATA) return env.ACIRA_SYNC_ENABLED === '1';
  return shipped === true;
}


// Round 4: each of these kinds has its OWN switch on top of SYNC_ENABLED, all OFF in a shipped build. Turning one on later is its one line; nothing else changes. A kind that is off is "not available": the engine
// never reads it, never uploads it and the interface draws no row for it.
//   PASSWORDS_SYNC_ENABLED   saved passwords (also needs real protected storage here, two-step sign-in on the account, and the person's own per-profile switch)
//   HISTORY_SYNC_ENABLED     visits and what was deleted from history
//   SIGNINS_SYNC_ENABLED     the "Sign back in" list
//   IDENTITY_SYNC_ENABLED    the profile's anonymous key, Insider certificate and recognition (with the one-time choice when both sides have their own)
// A test profile (ACIRA_BROWSER_TEST_DATA) follows only its own variable, as for SYNC_ENABLED: ACIRA_SYNC_PASSWORDS=1, ACIRA_SYNC_HISTORY=1, ACIRA_SYNC_SIGNINS=1, ACIRA_SYNC_IDENTITY=1 (all in HOOK_ENV).
const PASSWORDS_SYNC_ENABLED = false;
const HISTORY_SYNC_ENABLED = false;
const SIGNINS_SYNC_ENABLED = false;
const IDENTITY_SYNC_ENABLED = false;
// (the variables are read by their literal names, so the test-hooks inventory can see every one)
const KIND_SWITCHES = Object.freeze({
  passwords: { shipped: PASSWORDS_SYNC_ENABLED, test: (env) => env.ACIRA_SYNC_PASSWORDS === '1' },
  history: { shipped: HISTORY_SYNC_ENABLED, test: (env) => env.ACIRA_SYNC_HISTORY === '1' },
  signins: { shipped: SIGNINS_SYNC_ENABLED, test: (env) => env.ACIRA_SYNC_SIGNINS === '1' },
  identity: { shipped: IDENTITY_SYNC_ENABLED, test: (env) => env.ACIRA_SYNC_IDENTITY === '1' },
});

/** Is this kind's own switch on for this run? (Only the kinds above have one; any other name is false.) A test profile follows its variable alone. */
function kindEnabled(kind, env = process.env, shipped) {
  const entry = Object.hasOwn(KIND_SWITCHES, kind) ? KIND_SWITCHES[kind] : null;
  if (!entry) return false;
  if (env && env.ACIRA_BROWSER_TEST_DATA) return entry.test(env);
  return (shipped === undefined ? entry.shipped : shipped) === true;
}

/** A kind's switch: a test profile follows its own variable alone (the variable's name is written out in each function, so a search for it finds it); every other run follows the shipped constant. */
const isTest = (env) => Boolean(env && env.ACIRA_BROWSER_TEST_DATA);
const favoritesSyncEnabled = (env = process.env, constant = FAVORITES_SYNC_ENABLED) => (isTest(env) ? env.ACIRA_SYNC_FAVORITES === '1' : constant === true);
const customizeSyncEnabled = (env = process.env, constant = CUSTOMIZE_SYNC_ENABLED) => (isTest(env) ? env.ACIRA_SYNC_CUSTOMIZE === '1' : constant === true);
const tabsSyncEnabled = (env = process.env, constant = TABS_SYNC_ENABLED) => (isTest(env) ? env.ACIRA_SYNC_TABS === '1' : constant === true);

module.exports = { SYNC_ENABLED, syncEnabled, PASSWORDS_SYNC_ENABLED, HISTORY_SYNC_ENABLED, SIGNINS_SYNC_ENABLED, IDENTITY_SYNC_ENABLED, KIND_SWITCHES, kindEnabled, FAVORITES_SYNC_ENABLED, CUSTOMIZE_SYNC_ENABLED, TABS_SYNC_ENABLED, favoritesSyncEnabled, customizeSyncEnabled, tabsSyncEnabled };
