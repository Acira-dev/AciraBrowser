'use strict';
// Launch plan, optional accounts: the browser's side of the account service (Supabase's sign-in service, GoTrue, and its PostgREST key table and functions). Every request is one small JSON call on the
// profile's own session (so a proxy the person chose is used), with no cookies, no Referer, no cache and no redirects, sent only because the person asked for it. Nothing is logged: an answer's body is
// read for its error code and dropped.
//
// WHERE THE authKey GOES (the only secret-derived value ever put in a body; the password, the wrapKey and the data key never get here). It is sent to exactly these, and nowhere else:
//   (Round 4, security: the second step's code goes to the sign-in service's own `/auth/v1/factors/{id}/verify` and nowhere else; it is a short-lived one-time code, not a derived secret. The computers' sealed
//   names are a base64url text sealed with the data key; they go to `account_devices` only.)
//   the sign-up function (createAccount), the sign-in call (signIn), `PUT /auth/v1/user` (changePassword), and the four functions that check it on the server: account_key_put (keyPut),
//   account_key_promote (keyPromote), account_fresh (fresh) and account_delete (deleteAccount). Every other call here (verify, resend, recover, refresh, logout, the key read) carries only the
//   address, a mailed code, a token or nothing. The key rows are READ through the table and written only through those functions (the table refuses a direct write).
//
// Every call resolves {ok:true, ...} or {ok:false, error}; `error` is one of: offline (nothing answered), rate_limited, wrong (the sign-in value or a function's proof was refused), not_allowed (create: no valid
// Insider certificate, or not an active member), bad_code (verify: the mailed code is wrong or too old: the service says only that), weak_password, expired (the access token is no longer good), gone (refresh and getUser only: the
// service's own "this session is over" answer), refused (a key function said no), failed (anything else).
const { electronSend } = require('../feedback/feedback-client.cjs');

const EXPIRY_MARGIN = 60 * 1000;

const text = (value, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '');
/** The service's own name for what went wrong, from either body shape it uses. */
const codeOf = (json) => text(json?.error_code) || text(json?.code) || text(json?.error);
const messageOf = (json) => `${text(json?.msg)} ${text(json?.message)} ${text(json?.error_description)}`.toLowerCase();

/** The error a failed answer stands for. `answer.status` 0 or missing is "nothing answered". */
function failureOf(answer) {
  if (!answer || !answer.status) return 'offline';
  const code = codeOf(answer.json), message = messageOf(answer.json);
  if (answer.status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') return 'rate_limited';
  if (code === 'weak_password') return 'weak_password';
  if (code === 'invalid_credentials' || code === 'email_not_confirmed' || code === 'invalid_grant' && /invalid login credentials/.test(message) || /invalid login credentials/.test(message)) return 'wrong';
  if (['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'bad_jwt'].includes(code) || code === 'invalid_grant') return 'expired';
  if (answer.status === 401 || /jwt expired|invalid jwt/.test(message)) return 'expired';
  return 'failed';
}

/** The service's own answers that say a session is over (refresh and nothing else): only these may make this computer forget the account. */
const GONE = Object.freeze(['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'user_not_found']);

/** The answers of `GET /auth/v1/user` (401 or 403) that say the session behind an access token is over: the only ones that may make this computer forget the account on that call. */
const ENDED = Object.freeze(['session_not_found', 'session_expired', 'bad_jwt', 'user_not_found']);

/** The claims of an access token (a JWT): read, never checked (the services check them), and only the two the app needs. */
function claimsOf(accessToken) {
  try {
    const part = String(accessToken).split('.')[1];
    const claims = part ? JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) : null;
    return claims && typeof claims === 'object' ? { aal: typeof claims.aal === 'string' ? claims.aal : null, sessionId: typeof claims.session_id === 'string' && /^[0-9a-f-]{36}$/i.test(claims.session_id) ? claims.session_id : null } : { aal: null, sessionId: null };
  } catch { return { aal: null, sessionId: null }; }
}
/** The second-step factors in a user object: [{id, name, verified}] (TOTP only). `undefined` when the answer carries no user at all (nothing is known); `[]` for a user with none. */
function factorsOf(user) {
  if (!user || typeof user !== 'object') return undefined;
  if (!Array.isArray(user.factors)) return [];
  return user.factors.filter((f) => f && typeof f.id === 'string' && (f.factor_type === undefined || f.factor_type === 'totp')).map((f) => ({ id: f.id, name: text(f.friendly_name, 80), verified: f.status === 'verified' }));
}
/** A session from a sign-in answer, or null when it holds no access token. `aal` ('aal1' | 'aal2' | null) and `sessionId` come from the token's own claims; `factors` and `twoStep` (a verified factor exists) from the user. */
function sessionOf(json, now) {
  if (!json || typeof json.access_token !== 'string' || !json.access_token || typeof json.refresh_token !== 'string' || !json.refresh_token) return null;
  const seconds = Number.isFinite(json.expires_in) && json.expires_in > 0 ? json.expires_in : 3600;
  const userId = typeof json.user?.id === 'string' ? json.user.id : null;
  const claims = claimsOf(json.access_token), factors = factorsOf(json.user);
  return { accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: now() + seconds * 1000, userId, aal: claims.aal, sessionId: claims.sessionId, factors, twoStep: factors === undefined ? undefined : factors.some((f) => f.verified) };
}

const success = (status) => status >= 200 && status < 300;
/** What a failed second-step call stands for: `bad_code` (a wrong, used or old code or challenge), `aal` (the session is not at the level the call needs), else the usual. */
function mfaFailure(answer) {
  const code = answer && answer.json ? codeOf(answer.json) : '';
  if (['mfa_verification_failed', 'mfa_challenge_expired', 'mfa_verification_rejected', 'mfa_totp_verify_not_enabled'].includes(code)) return 'bad_code';
  if (code === 'insufficient_aal' || code === 'mfa_aal_required') return 'aal';
  return failureOf(answer);
}
const KINDS = ['password', 'password-next', 'recovery'];
const KEY_FUNCTIONS = ['ok', 'wrong', 'rate_limited', 'refused'];

function createAccountClient({ config, send, now = Date.now }) {
  const available = () => Boolean(config && config.url && config.key);
  const baseHeaders = (token) => ({ apikey: config.key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) });

  /** One call. Resolves the transport's {status, json} (a thrown error is "nothing answered"). */
  async function call(method, path, { body, token, headers = {}, session } = {}) {
    if (!available()) return { status: 0 };
    let answer;
    try { answer = await send({ url: `${config.url}${path}`, method, headers: { ...baseHeaders(token), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, session); } catch { answer = { status: 0 }; }
    return answer && answer.status ? answer : { status: 0 };
  }
  const sessionResult = (answer) => {
    if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
    const session = sessionOf(answer.json, now);
    return session ? { ok: true, session } : { ok: false, error: 'failed' };
  };
  const plain = (answer) => (success(answer.status) ? { ok: true } : { ok: false, error: failureOf(answer) });
  /** A key function (PostgREST rpc) answers the JSON text "ok" | "wrong" | "rate_limited" | "refused". */
  const keyFunction = async (name, body, accessToken, session) => {
    const answer = await call('POST', `/rest/v1/rpc/${name}`, { body, token: accessToken, session });
    if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
    const said = typeof answer.json === 'string' && KEY_FUNCTIONS.includes(answer.json) ? answer.json : null;
    return said === 'ok' ? { ok: true } : { ok: false, error: said || 'failed' };
  };

  return {
    available,
    /** Create. The service's public sign-up is OFF: the account is made by the account-signup function, which accepts only a request SIGNED by this profile's own key that carries its Insider
     * certificate (`sign(url, body)` -> the Acira-Key / Acira-Ts / Acira-Sig / Acira-Cert headers, or null when the profile has no readable key). The body is {email, password: authKey}: the derived
     * value only. The answer is NEUTRAL: 200 {ok:true} whether the address was new, waiting for its code or already confirmed (it never says which); 401 not_allowed (no valid certificate, or not an
     * active member), 429 rate_limited, anything else failed. The account is unconfirmed until its mailed code is verified; the session comes from that verify. */
    async createAccount(email, authKey, sign, session) {
      if (!config.signupUrl || typeof sign !== 'function') return { ok: false, error: 'failed' };
      const body = JSON.stringify({ email, password: authKey });
      let proof;
      try { proof = sign(config.signupUrl, body); } catch { proof = null; }
      if (!proof) return { ok: false, error: 'failed' };
      let answer;
      try { answer = await send({ url: config.signupUrl, method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json', ...proof }, body }, session); } catch { answer = { status: 0 }; }
      if (!answer || !answer.status) return { ok: false, error: 'offline' };
      if (answer.status === 200 && answer.json?.ok === true) return { ok: true };
      const named = text(answer.json?.error) || text(answer.json?.result);
      if (answer.status === 429 || named === 'rate_limited') return { ok: false, error: 'rate_limited' };
      if (answer.status === 401 && named !== 'clock_skew') return { ok: false, error: 'not_allowed' };
      return { ok: false, error: 'failed' };
    },
    async signIn(email, authKey, session) { return sessionResult(await call('POST', '/auth/v1/token?grant_type=password', { body: { email, password: authKey }, session })); },
    /** The mailed code of a sign-up (`type` 'signup') or of a forgotten password ('recovery') -> a session. The service answers a wrong and an expired code the same way (`otp_expired`): `bad_code`
     * stands for both, and the caller says which from its own clock. */
    async verify(type, email, code, session) {
      if (type !== 'signup' && type !== 'recovery') return { ok: false, error: 'failed' };
      const answer = await call('POST', '/auth/v1/verify', { body: { type, email, token: code }, session });
      if (success(answer.status)) return sessionResult(answer);
      const named = codeOf(answer.json), refused = answer.status >= 400 && answer.status < 500 && ![401, 429].includes(answer.status);
      return { ok: false, error: named === 'otp_expired' || (refused && named !== 'over_request_rate_limit') ? 'bad_code' : failureOf(answer) };
    },
    /** Another mail with the sign-up code. */
    async resend(email, session) { return plain(await call('POST', '/auth/v1/resend', { body: { type: 'signup', email }, session })); },
    /** A mail with a code to reset a forgotten password. The service answers the same whether or not the address has an account. */
    async recover(email, session) { return plain(await call('POST', '/auth/v1/recover', { body: { email }, session })); },
    /** A new session from a refresh token (the service hands out a new refresh token each time: the caller keeps it). ONLY the service's own "this session is over" answers (GONE) say `gone`: they are the
     * one thing that may make this computer forget the account. Anything else that fails, a bare 401 among it, is `offline`: nothing is known about the session, so nothing is wiped. */
    async refresh(refreshToken, session) {
      const answer = await call('POST', '/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: refreshToken }, session });
      if (success(answer.status)) return sessionResult(answer);
      return { ok: false, error: GONE.includes(codeOf(answer.json)) ? 'gone' : 'offline' };
    },
    /** Is the session behind this access token still alive? The table service (PostgREST) goes on honouring an access token until it expires, even after the sign-in service ended its session (another computer's
     * password reset), so only the sign-in service's own answer tells: 200 is alive; 401 or 403 with one of ENDED is `gone`; anything else (a network error, a server fault, a bare 401, a 429) is `offline`:
     * nothing is known, so nothing is wiped. */
    async getUser(accessToken, session) {
      const answer = await call('GET', '/auth/v1/user', { token: accessToken, session });
      if (success(answer.status)) return { ok: true, userId: typeof answer.json?.id === 'string' ? answer.json.id : null, ...(Array.isArray(answer.json?.factors) ? { factors: factorsOf(answer.json) } : {}) };
      return { ok: false, error: (answer.status === 401 || answer.status === 403) && ENDED.includes(codeOf(answer.json)) ? 'gone' : 'offline' };
    },
    async signOut(accessToken, session) { return plain(await call('POST', '/auth/v1/logout?scope=local', { token: accessToken, session })); },
    /** Ends every OTHER session of the account (this one stays). */
    async signOutOthers(accessToken, session) { return plain(await call('POST', '/auth/v1/logout?scope=others', { token: accessToken, session })); },
    /** The new sign-in value, with a signed-in session. `same` when it is the one the service already has. */
    async changePassword(accessToken, newAuthKey, session) {
      const answer = await call('PUT', '/auth/v1/user', { body: { password: newAuthKey }, token: accessToken, session });
      if (success(answer.status)) return { ok: true };
      if (codeOf(answer.json) === 'same_password') return { ok: true, same: true };
      return { ok: false, error: failureOf(answer) };
    },
    /** The account's key rows: {ok, rows: [{kind, wrapped, key_check, kdf}]}. Read through the table (the table allows no write). */
    async readKeys(accessToken, session) {
      const answer = await call('GET', '/rest/v1/account_keys?select=kind,wrapped,key_check,kdf', { token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      const rows = answer.json.filter((row) => row && KINDS.includes(row.kind) && typeof row.wrapped === 'string' && typeof row.key_check === 'string');
      // A row without a version number is not taken for version 1: it is kept with `kdf: null`, which no code knows.
      return { ok: true, rows: rows.map((row) => ({ kind: row.kind, wrapped: row.wrapped, key_check: row.key_check, kdf: Number.isInteger(row.kdf) ? row.kdf : null })) };
    },
    /** account_key_put: the first `password` row, or a `password-next` / `recovery` row (replacing). The server checks `authKey` is the account's password. `kdf` is the version of the key derivation (1). */
    async keyPut(accessToken, authKey, kind, wrapped, check, session, kdf = 1) {
      if (!KINDS.includes(kind)) return { ok: false, error: 'failed' };
      return keyFunction('account_key_put', { p_auth: authKey, p_kind: kind, p_wrapped: wrapped, p_key_check: check, p_kdf: kdf }, accessToken, session);
    },
    /** account_key_promote: the `password-next` row becomes the `password` row (`authKey` is the NEW password). */
    async keyPromote(accessToken, authKey, session) { return keyFunction('account_key_promote', { p_auth: authKey }, accessToken, session); },
    /** account_fresh: every key row is replaced by one new `password` row (version `kdf`, 1). */
    async fresh(accessToken, authKey, wrapped, check, session, kdf = 1) { return keyFunction('account_fresh', { p_auth: authKey, p_wrapped: wrapped, p_key_check: check, p_kdf: kdf }, accessToken, session); },
    /** account_delete: the account, its key rows and its sessions go. */
    async deleteAccount(accessToken, authKey, session) { return keyFunction('account_delete', { p_auth: authKey }, accessToken, session); },

    // ---- round 4: Your computers, the second step, the recovery row ------------------------------------------------------------------------------------------------------------------
    /** Enrol a TOTP authenticator: {ok, id, secret, uri, qr}. `qr` is the service's own SVG picture as a data address (shown in an <img>, never run). The factor is unverified until a code is verified. */
    async mfaEnroll(accessToken, name, session) {
      const answer = await call('POST', '/auth/v1/factors', { body: { factor_type: 'totp', friendly_name: text(name, 60), issuer: 'Acira' }, token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: mfaFailure(answer) };
      const totp = answer.json?.totp, secret = text(totp?.secret, 200), uri = text(totp?.uri, 600), qr = text(totp?.qr_code, 200 * 1024);
      if (typeof answer.json?.id !== 'string' || !/^[A-Za-z2-7]{16,128}$/.test(secret) || !uri.startsWith('otpauth://')) return { ok: false, error: 'failed' };
      return { ok: true, id: answer.json.id, secret, uri, qr: /^data:image\/svg\+xml[;,]/.test(qr) && !/<script|\son\w+\s*=|javascript:/i.test(qr) ? qr : '' };
    },
    /** A challenge for a factor: {ok, challengeId}. */
    async mfaChallenge(accessToken, factorId, session) {
      if (!/^[0-9a-f-]{36}$/i.test(String(factorId))) return { ok: false, error: 'failed' };
      const answer = await call('POST', `/auth/v1/factors/${factorId}/challenge`, { body: {}, token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: mfaFailure(answer) };
      return typeof answer.json?.id === 'string' ? { ok: true, challengeId: answer.json.id } : { ok: false, error: 'failed' };
    },
    /** A code for a challenge -> a NEW session at `aal2` (a wrong or old code: `bad_code`). */
    async mfaVerify(accessToken, factorId, challengeId, code, session) {
      if (!/^[0-9a-f-]{36}$/i.test(String(factorId)) || typeof challengeId !== 'string' || !/^[0-9]{6}$/.test(String(code))) return { ok: false, error: 'failed' };
      const answer = await call('POST', `/auth/v1/factors/${factorId}/verify`, { body: { challenge_id: challengeId, code }, token: accessToken, session });
      return success(answer.status) ? sessionResult(answer) : { ok: false, error: mfaFailure(answer) };
    },
    /** Remove a factor (a verified one needs a session at aal2). */
    async mfaRemove(accessToken, factorId, session) {
      if (!/^[0-9a-f-]{36}$/i.test(String(factorId))) return { ok: false, error: 'failed' };
      const answer = await call('DELETE', `/auth/v1/factors/${factorId}`, { token: accessToken, session });
      return success(answer.status) ? { ok: true } : { ok: false, error: mfaFailure(answer) };
    },
    /** account_sessions(): the account's sessions {ok, sessions: [{id, createdAt, updatedAt, userAgent, label, current}]} (no address of any kind). */
    async sessions(accessToken, session) {
      const answer = await call('POST', '/rest/v1/rpc/account_sessions', { body: {}, token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      const stamp = (value) => (typeof value === 'string' ? value.slice(0, 40) : null);
      return { ok: true, sessions: answer.json.filter((row) => row && typeof row.id === 'string' && /^[0-9a-f-]{36}$/i.test(row.id)).slice(0, 100).map((row) => ({ id: row.id, createdAt: stamp(row.created_at), updatedAt: stamp(row.updated_at), userAgent: text(row.user_agent, 300), label: typeof row.label === 'string' ? row.label.slice(0, 700) : null, current: row.is_current === true })) };
    },
    /** account_session_end(id): one of the caller's own sessions. */
    async endSessionById(accessToken, sessionId, session) {
      if (!/^[0-9a-f-]{36}$/i.test(String(sessionId))) return { ok: false, error: 'failed' };
      return keyFunction('account_session_end', { p_session: sessionId }, accessToken, session);
    },
    /** This computer's sealed name for the session in its own token (an upsert of one row). */
    async nameSession(accessToken, sessionId, sealed, session) {
      if (!/^[0-9a-f-]{36}$/i.test(String(sessionId))) return { ok: false, error: 'failed' };
      const answer = await call('POST', '/rest/v1/account_devices?on_conflict=user_id,session_id', { body: { session_id: sessionId, label: sealed }, token: accessToken, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, session });
      return plain(answer);
    },
    /** When each key row was last written (the security page's "made on 20 Nov"): {ok, dates: {kind: ISO text}}. A separate read, made only by the security page. */
    async keyDates(accessToken, session) {
      const answer = await call('GET', '/rest/v1/account_keys?select=kind,updated_at', { token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      if (!Array.isArray(answer.json)) return { ok: false, error: 'failed' };
      const dates = {};
      for (const row of answer.json) if (row && KINDS.includes(row.kind) && typeof row.updated_at === 'string') dates[row.kind] = row.updated_at.slice(0, 40);
      return { ok: true, dates };
    },
    /** account_recovery_remove: the `recovery` row goes (the password proof is checked on the server). */
    async recoveryRemove(accessToken, authKey, session) { return keyFunction('account_recovery_remove', { p_auth: authKey }, accessToken, session); },
  };
}

/** A transport that needs no Electron (the end-to-end script): `send({url, method, headers, body, timeoutMs})` -> {status, json}. No cookies, no redirects. */
function nodeSend(userAgent = 'Acira/account') {
  return async ({ url, method, headers, body, timeoutMs = 15000 }) => {
    const response = await fetch(url, { method, body, redirect: 'error', headers: { 'User-Agent': userAgent, ...headers }, signal: AbortSignal.timeout(timeoutMs) });
    let json;
    try { const raw = await response.text(); if (raw.length <= 256 * 1024) json = JSON.parse(raw); } catch { json = undefined; }
    return { status: response.status, json };
  };
}

module.exports = { createAccountClient, failureOf, sessionOf, claimsOf, factorsOf, nodeSend, electronSend, EXPIRY_MARGIN, KINDS, GONE, ENDED };
