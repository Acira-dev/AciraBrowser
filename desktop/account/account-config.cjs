'use strict';
// Launch plan, optional accounts: where the account service is. Until BOTH an address and a key are known the account feature does not exist (no row, no request). Nothing here is a secret: the
// key is the project's PUBLIC key (the one every app and web page of a Supabase project carries; what a person may reach is decided by the row rules on the server's side).
// A test profile (ACIRA_BROWSER_TEST_DATA) never uses what is written here: only what QA names itself, plain http allowed on this computer:
//   ACIRA_ACCOUNT_ENABLED   1 to turn the feature on for this test profile (the shipped switch below is false and stays false until the team turns it on)
//   ACIRA_ACCOUNT_URL   the service's base address (https, or http://127.0.0.1:<port>)
//   ACIRA_ACCOUNT_KEY   its public key
//   ACIRA_ACCOUNT_COMPUTERS   1 to turn on "Your computers" (the list of sessions and their sealed names) for this test profile (the shipped switch COMPUTERS_ENABLED is false)
//   ACIRA_ACCOUNT_SECURITY    1 to turn on two-step sign-in and the recovery key for this test profile (the shipped switch SECURITY_ENABLED is false)
//   ACIRA_ACCOUNT_SIGNUP_URL   the account-signup function (public sign-up on the service is OFF: an account is made only through this signed, Insider-only call); without it a test profile cannot create an account
// Same pattern as desktop/insider/insider-config.cjs.
const { checkedEndpoint } = require('../browser-services/metrics.cjs');

const SHIPPED = Object.freeze({
  url: 'https://lzdndhalljkmqabbtruv.supabase.co',
  key: 'sb_publishable_E6y9vdPmsHNccCWZ8ljQ9Q_ez6mRwUH',
  signupUrl: 'https://lzdndhalljkmqabbtruv.supabase.co/functions/v1/account-signup',
});

/**
 * The compile-time switch (launch plan, round 3): while it is false the account feature does not exist for a real profile: `account.state` answers `available: false`, there is no Account row,
 * no page and no request of any kind. Turning accounts on later is this one line (plus the address list entry in the signed list). A test profile ignores it and needs
 * ACIRA_ACCOUNT_ENABLED=1 together with its own address and key.
 */
const ACCOUNTS_ENABLED = false;

/**
 * Two more compile-time switches (round 4, account security), each OFF in the shipped build and each independent of ACCOUNTS_ENABLED (which must be on for either to do anything):
 *   COMPUTERS_ENABLED  "Your computers": this computer's sealed name is written at sign-in, the list of the account's sessions is read, a session can be ended.
 *   SECURITY_ENABLED   two-step sign-in (the sign-in service's TOTP second step, with a second authenticator as the way in when one is lost) and the 12-word recovery key. With it off the main process ignores
 *                      any second-step information the sign-in service sends, answers every security message `failed` and makes no request for it; `accounts.twoStepOn()` is false.
 * A test profile follows ACIRA_ACCOUNT_COMPUTERS / ACIRA_ACCOUNT_SECURITY alone (with ACIRA_ACCOUNT_ENABLED); every other run follows the shipped switch.
 */
const COMPUTERS_ENABLED = false;
const SECURITY_ENABLED = false;
const computersEnabled = (env = process.env, shipped = COMPUTERS_ENABLED) => (env && env.ACIRA_BROWSER_TEST_DATA ? env.ACIRA_ACCOUNT_COMPUTERS === '1' : shipped === true);
const securityEnabled = (env = process.env, shipped = SECURITY_ENABLED) => (env && env.ACIRA_BROWSER_TEST_DATA ? env.ACIRA_ACCOUNT_SECURITY === '1' : shipped === true);

const KEY_SHAPE = /^[A-Za-z0-9._-]{8,2000}$/;

/** {url, key, signupUrl ('' when none), allowLocal} (url without a trailing slash), or null when this profile has no account feature. */
function accountConfig(env = process.env, shipped = SHIPPED, enabled = ACCOUNTS_ENABLED) {
  const test = Boolean(env.ACIRA_BROWSER_TEST_DATA);
  if (test ? env.ACIRA_ACCOUNT_ENABLED !== '1' : enabled !== true) return null;
  const url = checkedEndpoint((test ? env.ACIRA_ACCOUNT_URL : shipped.url) || '', { allowLocal: test }).replace(/\/+$/, '');
  const key = String((test ? env.ACIRA_ACCOUNT_KEY : shipped.key) || '').trim();
  if (!url || !KEY_SHAPE.test(key)) return null;
  const signupUrl = checkedEndpoint((test ? env.ACIRA_ACCOUNT_SIGNUP_URL : shipped.signupUrl) || '', { allowLocal: test });
  return { url, key, signupUrl, allowLocal: test };
}

module.exports = { accountConfig, SHIPPED, ACCOUNTS_ENABLED, COMPUTERS_ENABLED, SECURITY_ENABLED, computersEnabled, securityEnabled };
