'use strict';
// Launch plan, optional accounts: the browser's side of the account service (Supabase's sign-in service, GoTrue, and its PostgREST key table and functions). Every request is one small JSON call on the
// profile's own session (so a proxy the person chose is used), with no cookies, no Referer, no cache and no redirects, sent only because the person asked for it. Nothing is logged: an answer's body is
// read for its error code and dropped.
//
// WHERE THE authKey GOES (the only secret-derived value ever put in a body; the password, the wrapKey and the data key never get here). It is sent to exactly these, and nowhere else:
//   (Round 4, security: the second step's code goes to the sign-in service's own `/auth/v1/factors/{id}/verify` and nowhere else; it is a short-lived one-time code, not a derived secret. The computers' sealed
//   names are a base64url text sealed with the data key; they go to `account_devices` only.)
//   the sign-up function (createAccount), the sign-in call (signIn), `PUT /auth/v1/user` (changePassword), and the three functions that check it on the server: account_key_put (keyPut),
//   account_key_promote (keyPromote) and account_fresh (fresh). Every other call here (verify, resend, recover, refresh, logout, the key read, and since 14.10 the delete, which is Acira Cloud's own
//   `delete-account` function on a session the password has just proved, and account_kept_key) carries only the address, a mailed code, a token or nothing. The key rows are READ through the table and written only through those functions (the table refuses a direct write).
//
// Every call resolves {ok:true, ...} or {ok:false, error}; `error` is one of: offline (nothing answered), rate_limited, wrong (the sign-in value or a function's proof was refused), not_allowed (create: no valid
// Insider certificate, or not an active member), bad_code (verify: the mailed code is wrong or too old: the service says only that), weak_password, expired (the access token is no longer good), gone (refresh and getUser only: the
// service's own "this session is over" answer), refused (a key function said no), failed (anything else).
const { electronSend } = require('../feedback/feedback-client.cjs');
const { qrCode } = require('../browser-services/qr-code.cjs');

const EXPIRY_MARGIN = 60 * 1000;

/** The picture of the authenticator's otpauth address, made here: black modules on white with the four-module quiet zone, as an SVG data address (shown in an <img>, never run). The sign-in service's own `totp.qr_code` is NOT used: measured on the real service (GoTrue 2.186,
 *  Beta 15) it is a raw XML text of about 320 KB, not a data address, so it never showed; and the secret then never leaves for any picture maker. '' when the address is too long for a code (never for an otpauth address). */
function qrPicture(uri) {
  const code = qrCode(uri, { maxBytes: 600 });
  if (!code) return '';
  const quiet = 4, side = code.size + quiet * 2;
  let path = '';
  code.rows.forEach((row, y) => { for (let x = 0; x < row.length;) { if (row[x] !== '1') { x++; continue; } let end = x; while (end < row.length && row[end] === '1') end++; path += `M${x + quiet} ${y + quiet}h${end - x}v1h-${end - x}z`; x = end; } });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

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

/** The session is over; `deleted` when the service says that the person is not there any more (it says so for an access token that is still good, not for a renewal: then only that the session is over is known). */
const goneBy = (answer) => ({ ok: false, error: 'gone', ...(codeOf(answer.json) === 'user_not_found' ? { deleted: true } : {}) });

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

// control characters and the invisible ones (zero-width, direction marks, isolates, separators): a name is shown to say WHOSE account it is, so nothing may hide in it
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;
/** Who a provider sign-in says the person is: {email, name, avatarUrl, password (the account already has an e-mail and password way in)}. */
function personOf(user) {
  const meta = user && typeof user.user_metadata === 'object' && user.user_metadata ? user.user_metadata : {}, app = user && typeof user.app_metadata === 'object' && user.app_metadata ? user.app_metadata : {};
  const link = text(meta.avatar_url, 500) || text(meta.picture, 500);
  const password = Array.isArray(app.providers) && app.providers.includes('email');
  return {
    email: text(user?.email, 320).trim().toLowerCase(), name: [...(text(meta.full_name) || text(meta.name) || text(meta.user_name)).replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim(),
    avatarUrl: /^https:\/\//.test(link) ? link : '', password,
  };
}

const success = (status) => status >= 200 && status < 300;
/** What a failed second-step call stands for: `bad_code` (a wrong, used or old code or challenge), `aal` (the session is not at the level the call needs), else the usual. */
function mfaFailure(answer) {
  const code = answer && answer.json ? codeOf(answer.json) : '';
  if (['mfa_verification_failed', 'mfa_challenge_expired', 'mfa_verification_rejected', 'mfa_totp_verify_not_enabled'].includes(code)) return 'bad_code';
  if (code === 'insufficient_aal' || code === 'mfa_aal_required') return 'aal';
  return failureOf(answer);
}
const PAID_PLANS = Object.freeze(['plus', 'pro', 'team']);
const KINDS = ['password', 'password-next', 'recovery'];
const KEY_FUNCTIONS = ['ok', 'wrong', 'rate_limited', 'refused'];

function createAccountClient({ config, send, now = Date.now }) {
  const available = () => Boolean(config && config.url && config.key);
  const baseHeaders = (token) => ({ apikey: config.key, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) });

  /** One call. Resolves the transport's {status, json} (a thrown error is "nothing answered"). */
  async function call(method, path, { body, token, headers = {}, session, jsonMax } = {}) {
    if (!available()) return { status: 0 };
    let answer;
    try { answer = await send({ url: `${config.url}${path}`, method, headers: { ...baseHeaders(token), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(jsonMax ? { jsonMax } : {}) }, session); } catch { answer = { status: 0 }; }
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
    /** The same calls, cut off when `signal` aborts (what is cut off reads as "nothing answered"). */
    withSignal: (signal) => createAccountClient({ config, now, send: (request, session) => send({ ...request, signal }, session) }),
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
      if (named === 'network_limit') return { ok: false, error: 'network_limit' };
      if (named === 'busy_hour' || named === 'mail_busy') return { ok: false, error: named };   // v2: the project's hour of new accounts is full / its mail cap is reached (nothing the person did)   // Beta 15 (v2): the day's new accounts from this network are used up (a school or an office shares one)
      if (answer.status === 429 || named === 'rate_limited') return { ok: false, error: 'rate_limited' };
      if (answer.status === 401 && named === 'clock_skew') return { ok: false, error: 'clock' };   // Beta 15 (S-1): the computer's date and time are off; not_allowed is a sign-up that is closed to this profile
      if (answer.status === 401) return { ok: false, error: 'not_allowed' };
      return { ok: false, error: 'failed' };
    },
    async signIn(email, authKey, session) { return sessionResult(await call('POST', '/auth/v1/token?grant_type=password', { body: { email, password: authKey }, session })); },
    /** The address the person's own tab opens to sign in at a provider (`provider` is the SERVICE's name for it). It carries the challenge, never the verifier. */
    authorizeUrl({ provider, scopes, redirectTo, challenge }) {
      const url = new URL(`${config.url}/auth/v1/authorize`);
      url.searchParams.set('provider', provider);
      if (scopes) url.searchParams.set('scopes', scopes);
      url.searchParams.set('redirect_to', redirectTo); url.searchParams.set('code_challenge', challenge); url.searchParams.set('code_challenge_method', 's256');
      return url.toString();
    },
    /** The one-use code a provider sign-in came back with, and its verifier -> {ok, session, person}. */
    async exchangeCode(code, verifier, session) {
      const answer = await call('POST', '/auth/v1/token?grant_type=pkce', { body: { auth_code: code, code_verifier: verifier }, session }), made = sessionResult(answer);
      return made.ok ? { ...made, person: personOf(answer.json?.user) } : { ok: false, error: made.error === 'offline' ? 'offline' : 'failed' };
    },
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
      return GONE.includes(codeOf(answer.json)) ? goneBy(answer) : { ok: false, error: 'offline' };
    },
    /** Is the session behind this access token still alive? The table service (PostgREST) goes on honouring an access token until it expires, even after the sign-in service ended its session (another computer's
     * password reset), so only the sign-in service's own answer tells: 200 is alive; 401 or 403 with one of ENDED is `gone`; anything else (a network error, a server fault, a bare 401, a 429) is `offline`:
     * nothing is known, so nothing is wiped. */
    async getUser(accessToken, session) {
      const answer = await call('GET', '/auth/v1/user', { token: accessToken, session });
      if (success(answer.status)) return { ok: true, userId: typeof answer.json?.id === 'string' ? answer.json.id : null, ...(Array.isArray(answer.json?.factors) ? { factors: factorsOf(answer.json) } : {}), providers: Array.isArray(answer.json?.app_metadata?.providers) ? answer.json.app_metadata.providers.filter((p) => typeof p === 'string') : [] };
      return (answer.status === 401 || answer.status === 403) && ENDED.includes(codeOf(answer.json)) ? goneBy(answer) : { ok: false, error: 'offline' };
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
    /** 14.10: the account's own delete (the `delete-account` function of Acira Cloud): cancels a paid plan first, then deletes the person; everything of theirs goes with them. {ok} | {ok:false, error}. */
    async deleteEverything(accessToken, session) {
      const answer = await call('POST', '/functions/v1/delete-account', { body: { confirm: true }, token: accessToken, session });
      return success(answer.status) && answer.json && answer.json.deleted === true ? { ok: true } : { ok: false, error: answer.status ? failureOf(answer) : 'offline' };
    },
    /** PLANS (24 Dec 2026): what this account pays, read from Acira Cloud's own plan answer (the one the agent reads for its account; nothing is changed by it). {ok, plan: 'plus' | 'pro' | 'team' | null, userId} |
     *  {ok:false, error}. A subscription whose payment failed still exists (the plan in force may be Free by then): it counts, since a second one beside it would be charged too. One that ended does not. */
    async planOf(accessToken, session) {
      const answer = await call('GET', '/functions/v1/entitlements', { token: accessToken, session });
      if (!success(answer.status)) return { ok: false, error: answer.status ? failureOf(answer) : 'offline' };
      const who = answer.json?.account, bill = answer.json?.billing;
      if (!who || typeof who.plan !== 'string') return { ok: false, error: 'failed' };
      const running = ['active', 'trialing', 'past_due'].includes(bill?.status ?? who.status) ? bill?.subscribedPlan : null;
      return { ok: true, plan: [who.plan, running].find((id) => PAID_PLANS.includes(id)) || null, userId: typeof who.userId === 'string' ? who.userId : null };
    },

    // ---- round 4: Your computers, the second step, the recovery row ------------------------------------------------------------------------------------------------------------------
    /** Enrol a TOTP authenticator: {ok, id, secret, uri, qr}. `qr` is the picture made here from the otpauth address (an SVG data address, shown in an <img>, never run). The factor is unverified until a code is verified. */
    async mfaEnroll(accessToken, name, session) {
      const answer = await call('POST', '/auth/v1/factors', { body: { factor_type: 'totp', friendly_name: text(name, 60), issuer: 'Acira' }, token: accessToken, session, jsonMax: 1024 * 1024 });
      if (!success(answer.status)) return { ok: false, error: mfaFailure(answer) };
      const totp = answer.json?.totp, secret = text(totp?.secret, 200), uri = text(totp?.uri, 600);
      if (typeof answer.json?.id !== 'string' || !/^[A-Za-z2-7]{16,128}$/.test(secret) || !uri.startsWith('otpauth://')) return { ok: false, error: 'failed' };
      return { ok: true, id: answer.json.id, secret, uri, qr: qrPicture(uri) };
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
    /** Does the account hold an identity package in the sync table (its pass, card and points)? Only whether the row is there: nothing of it is read. {ok, held}. */
    async holdsIdentity(accessToken, session) {
      const answer = await call('GET', '/rest/v1/sync_packages?section=eq.identity&select=section', { token: accessToken, session });
      return success(answer.status) && Array.isArray(answer.json) ? { ok: true, held: answer.json.length > 0 } : { ok: false, error: answer.status ? 'failed' : 'offline' };
    },
    /** account_kept_key (15.1): does this account need an Acira password? {ok, state: 'own' (it has a password or a lock of its own) | 'kept' (none needed; `check`: its key's check, null while there is no key) | 'none' (a service
     *  without this function)}. `take`: the key itself too (`dataKey`, a Buffer the caller wipes), made by the service when there is none; it is given only right after a sign-in (`old_session` later on). Else {ok:false, error}. */
    async keptKey(accessToken, session, { take = false } = {}) {
      const answer = await call('POST', '/rest/v1/rpc/account_kept_key', { body: { p_take: take === true }, token: accessToken, session });
      if (answer.status === 404) return { ok: true, state: 'none' };
      if (!success(answer.status)) return { ok: false, error: failureOf(answer) };
      const said = answer.json && typeof answer.json === 'object' ? answer.json : {};
      if (said.state === 'own') return { ok: true, state: 'own' };
      if (said.state !== 'kept') return { ok: false, error: ['old_session', 'rate_limited', 'refused'].includes(said.state) ? said.state : 'failed' };
      const check = typeof said.check === 'string' && /^[A-Za-z0-9_-]{22}$/.test(said.check) ? said.check : null;
      if (!take) return { ok: true, state: 'kept', check };
      const dataKey = typeof said.key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(said.key) ? Buffer.from(said.key, 'base64url') : null;
      if (!check || dataKey?.length !== 32) { dataKey?.fill(0); return { ok: false, error: 'failed' }; }
      return { ok: true, state: 'kept', check, dataKey };
    },
    /** account_kept_lock (15.1): the person chose a password, and the key the service keeps is locked with it from now on (`proof`: account-crypto.cjs ownProof, that this computer holds that key); the service's own copy goes in the same write.
     *  While a key is kept nothing else makes the account's first lock: account_key_put and account_fresh are refused. */
    async keptLock(accessToken, authKey, proof, wrapped, session, kdf = 1) { return keyFunction('account_kept_lock', { p_auth: authKey, p_proof: proof, p_wrapped: wrapped, p_kdf: kdf }, accessToken, session); },
    /** account_recovery_remove: the `recovery` row goes (the password proof is checked on the server). */
    async recoveryRemove(accessToken, authKey, session) { return keyFunction('account_recovery_remove', { p_auth: authKey }, accessToken, session); },
  };
}

/** A transport that needs no Electron (the end-to-end script): `send({url, method, headers, body, timeoutMs})` -> {status, json}. No cookies, no redirects. */
function nodeSend(userAgent = 'Acira/account') {
  return async ({ url, method, headers, body, timeoutMs = 15000 }) => {
    const response = await fetch(url, { method, body, redirect: 'error', headers: { 'User-Agent': userAgent, ...headers }, signal: AbortSignal.timeout(timeoutMs) });
    let json;
    try { const raw = await response.text(); if (raw.length <= 2 * 1024 * 1024) json = JSON.parse(raw); } catch { json = undefined; }
    return { status: response.status, json };
  };
}

module.exports = { createAccountClient, failureOf, sessionOf, personOf, claimsOf, factorsOf, nodeSend, electronSend, EXPIRY_MARGIN, KINDS, GONE, ENDED };
