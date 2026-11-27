'use strict';
// Where "Move or copy this profile to another computer" with a code talks to: Acira Cloud's `transfer` Edge Function (supabase-transfer/), which holds only locked bytes and deletes them as soon as
// the other computer has them. THE ADDRESS IS ASKED FROM THE SIGNED ADDRESS LIST each time (endpoints.cjs, service `transferRelay`; the built-in answer is packaging/endpoints.services.json): there
// is no project reference here any more. It is an address, never a key: the app holds no secret. While it is empty "Move with a code" says it is not available yet and offers the profile file.
// A test profile (ACIRA_BROWSER_TEST_DATA) never reaches the shipped address: it uses only an address QA names itself in ACIRA_TRANSFER_ENDPOINT, which may be
// plain http on 127.0.0.1 or localhost (the local stand-in, qa/transfer-relay/local-relay.mjs), and has none when QA names none.
const endpoints = require('./endpoints.cjs');

/** A Supabase project reference: 20 lowercase letters and digits (Project Settings > General). */
const PROJECT_REF = /^[a-z0-9]{20}$/;
/** The relay's address for a project reference, or '' when the reference is empty or not one. */
const endpointFor = (ref) => (PROJECT_REF.test(String(ref || '')) ? `https://${ref}.supabase.co/functions/v1/transfer` : '');

/** https only (plain http only for a local test server), no credentials, no query string, no fragment. Returns the address, or '' if it is not acceptable. */
function checkedEndpoint(value, { allowLocal = false } = {}) {
  if (!value) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  const local = allowLocal && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash) return '';
  return url.href.replace(/\/+$/, '');
}

/** The address this process uses right now: the signed list's (else the built-in) one, or, in a test profile, only the one QA named. '' means "not available". */
function resolveEndpoint(env = process.env) {
  return checkedEndpoint(endpoints.get('transferRelay', env), { allowLocal: Boolean(env.ACIRA_BROWSER_TEST_DATA) });
}

module.exports = { get endpoint() { return resolveEndpoint(); }, get configured() { return Boolean(resolveEndpoint()); }, PROJECT_REF, endpointFor, checkedEndpoint, resolveEndpoint };
