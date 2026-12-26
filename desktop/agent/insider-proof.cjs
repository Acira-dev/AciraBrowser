'use strict';
// INS1: the Insider allowance, the device half. A person whose browser profile is an Insider (that profile holds a certificate the browser's own shipped keys verify, for the profile's own key)
// can show it to Acira's account service ONCE in a while, and the service then counts their agent tasks at the Insider allowance instead of Free's. This file only makes that one request's headers.
//  - It READS what the browser keeps (the profile's key through contributor-key.cjs, the certificate through insider-store.cjs, the shipped certificate keys through insider-config.cjs) and
//    writes nothing of its own: a profile that has no readable key, no certificate, or a certificate that does not verify for its own key makes NO request at all (the account stays Free).
//  - The private key never leaves contributor-key.cjs (it hands out signatures only), and a keyring is made fresh for each proof, so no key object outlives it. No key bytes, no seed and no
//    certificate text are ever returned except the certificate in its own Acira-Cert header, which is what the browser's own Insider requests send as well.
//  - It signs exactly ONE request shape: POST <functions address>/insider-credit with the body {"v":1,"aud":"acira-cloud","acct":"<the signed-in account's id>"}, so a proof cannot be reused for
//    another path, another audience or another account (the service checks all three, and the signature covers the path and the body).
//  - Which profile: the one the agent account signed in from (cloud-auth.cjs records it at sign-in). Only that profile's key is ever used; a person with several profiles does not lend a second key.
const fs = require('node:fs');
const path = require('node:path');

/** The one address path this module signs for (the service compares the signed path with its own constant). */
const SIGNED_PATH = '/functions/v1/insider-credit';
const AUDIENCE = 'acira-cloud';
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROFILE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

/**
 * @param {{ userDataDir: string, keys?: object|null, env?: Record<string, string|undefined>, fsApi?: typeof fs, now?: () => number,
 *           browser?: { createContributorKeys?: Function, createInsiderStore?: Function, insiderConfig?: Function, loadKeys?: Function, readCertificate?: Function } }} opts
 *   `keys` is the browser's protected-storage wrapper (passwords/vault.cjs safeStorageKeys). `browser` lets a test replace the browser's own modules; by default they are required read-only.
 */
function createInsiderProof(opts) {
  const fsApi = opts.fsApi || fs;
  const now = opts.now || Date.now;
  const browser = opts.browser || {};
  const modules = () => ({
    createContributorKeys: browser.createContributorKeys || require('../feedback/contributor-key.cjs').createContributorKeys,
    createInsiderStore: browser.createInsiderStore || require('../insider/insider-store.cjs').createInsiderStore,
    insiderConfig: browser.insiderConfig || require('../insider/insider-config.cjs').insiderConfig,
    loadKeys: browser.loadKeys || require('../insider/acira-signing.cjs').loadKeys,
    readCertificate: browser.readCertificate || require('../insider/acira-signing.cjs').readCertificate,
  });
  const contributorDir = path.join(opts.userDataDir, 'contributor');
  // the browser keeps the certificate beside the key (feedback-service.cjs: <contributor dir>/insider), one small file per profile
  const insiderDir = path.join(contributorDir, 'insider');

  /**
   * The signed request for this profile and this account, or null when there is nothing honest to show: no profile, no readable key, no certificate, a certificate that is not verified by the
   * browser's shipped keys for this profile's own key, an address that is not the one path, or an account id that is not an id. `url` is the service's address of `insider-credit`.
   * Returns { body, headers } where `headers` are the Acira-Key / Acira-Ts / Acira-Sig / Acira-Cert headers and nothing else.
   */
  function proof({ profileId, accountId, url, preview = false }) {
    try {
      if (typeof profileId !== 'string' || !PROFILE_ID.test(profileId)) return null;
      if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId)) return null;
      let target;
      try { target = new URL(url); } catch { return null; }
      if (target.pathname !== SIGNED_PATH || target.search || target.hash || !(target.protocol === 'https:' || (target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)))) return null;
      const m = modules();
      const keyring = m.createContributorKeys({ dir: contributorDir, keys: opts.keys || null, now, fileSystem: fsApi }); // fresh: nothing of the key outlives this call
      const own = keyring.peek(profileId);
      if (!own || own.state !== 'ready' || typeof own.publicKey !== 'string') return null;
      const store = m.createInsiderStore({ dir: insiderDir, fileSystem: fsApi });
      const cert = store.read(profileId).cert;
      if (typeof cert !== 'string' || !cert) return null;
      const verdict = m.readCertificate(cert, { keys: m.loadKeys(m.insiderConfig(opts.env || process.env).keys), subject: own.publicKey });
      if (!verdict || verdict.ok !== true) return null;
      const body = JSON.stringify(preview === true ? { v: 1, aud: AUDIENCE, acct: accountId, preview: true } : { v: 1, aud: AUDIENCE, acct: accountId });
      const headers = keyring.sign(profileId, { method: 'POST', url: target.toString(), body, cert });
      if (!headers || typeof headers !== 'object') return null;
      return { body, headers: pickHeaders(headers) };
    } catch {
      return null; // anything unexpected is "no proof", never a half proof
    }
  }

  /** INS6: does this profile hold an Insider certificate that verifies for its own key? Reads only; nothing is signed or sent. */
  function holds(profileId) {
    try {
      if (typeof profileId !== 'string' || !PROFILE_ID.test(profileId)) return false;
      const m = modules();
      const own = m.createContributorKeys({ dir: contributorDir, keys: opts.keys || null, now, fileSystem: fsApi }).peek(profileId);
      if (!own || own.state !== 'ready' || typeof own.publicKey !== 'string') return false;
      const cert = m.createInsiderStore({ dir: insiderDir, fileSystem: fsApi }).read(profileId).cert;
      if (typeof cert !== 'string' || !cert) return false;
      const verdict = m.readCertificate(cert, { keys: m.loadKeys(m.insiderConfig(opts.env || process.env).keys), subject: own.publicKey });
      return Boolean(verdict && verdict.ok === true);
    } catch { return false; }
  }

  return { proof, holds };
}

const HEADER_NAMES = ['Acira-Key', 'Acira-Ts', 'Acira-Sig', 'Acira-Cert'];
function pickHeaders(headers) {
  const out = {};
  for (const name of HEADER_NAMES) if (typeof headers[name] === 'string') out[name] = headers[name];
  return out;
}

module.exports = { createInsiderProof, SIGNED_PATH, AUDIENCE };
