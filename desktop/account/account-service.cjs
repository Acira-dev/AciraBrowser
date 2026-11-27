'use strict';
// Launch plan, optional accounts: the account service (email + password), the base of the later sync feature. One service for the whole app, made by the feedback service (feedback-service.cjs
// routes every `account.*` request here, the same way it routes `insider.*`), and answering under `account`.
//
// THE RULES (each tested in tests/account-service.test.cjs and tests/account-secrets.test.cjs):
//  - The password is used once and dropped. It is turned into two keys on this computer (account-crypto.cjs): the authKey (the only thing sent, as the sign-in "password") and the wrapKey
//    (never sent, never written). Neither the password, the authKey, the wrapKey nor the data key is ever logged; nothing here keeps them in an object that outlives the call, with ONE exception:
//    the keys of a create that is waiting for its mailed code (see `pending`).
//  - An account is only for an ordinary profile that holds an Insider certificate and has the feature configured. A private window, a Tor window or a private profile has none.
//  - The service's public sign-up is OFF: `account.create` goes through the account-signup function, SIGNED by the profile's own key and carrying its Insider certificate. The account stays
//    unconfirmed until the 6-digit code the service mails is entered (`account.confirm`), which gives the first session; then the data key is made and its lock written.
//  - PENDING CREATE: the derived keys of a create that waits for its code ({email, authKey, wrapKey}) live in memory ONLY. They are never written to a file or a log, they are dropped after 10 minutes,
//    on sign-out, when the profile is removed and when the app quits (`stop`), and a new create replaces them. The authKey is a string (JavaScript cannot wipe one): it is only ever referenced from
//    that one entry, which is deleted; the wrapKey is a Buffer and is overwritten with zeros.
//  - The authKey is sent only to: the sign-up function, the sign-in call, `PUT /auth/v1/user` and the four `account_*` functions (account-client.cjs says which call is which). Nowhere else.
//  - Sign-in never makes a new data key by itself: an account with no key row answers `key_missing`, and only `account.start-fresh` (the person's own yes) makes one.
//  - What stays on the computer (account-store.cjs): email, user id, kdf, the refresh token and the data key (the last two wrapped by the operating system's protected storage). WITHOUT protected
//    storage (and on Linux with the `basic_text` or `unknown` backend, account-storage.cjs) nothing is written and the request is refused with `storage`. Local browsing data is never touched.
//  - A bare 401, a failed refresh that is not the service's own "this session is over" answer, and every other failure NEVER wipe the local file (account-client.cjs `refresh`); a file that cannot be read
//    is treated as signed out and removed.
//  - Requests on one profile run one after another (a refresh token is used once).
//  - The table service honours an access token until it expires even after the sign-in service ended its session (another computer's password reset), so a request that reads or writes the account
//    first asks the sign-in service (client.getUser) whether the session is alive: `gone` (its own "this session is over" answers) forgets the local account exactly as a refused refresh does; any other
//    failure to ask wipes nothing and the request goes on. The sync engine's token call asks at most once every 5 minutes per profile (CHECK_MS).
//
// Requests and answers (`view` = {available, signedIn, email, busy, problem: null|'offline'|'storage', pending: null|'code'; while pending, `email` is the address the code went to); every answer carries `view`:
// EVERY request also carries `profileId`: the profile the page was opened for (round 3). Main refuses a request whose `profileId` is missing or is not the window's active profile (accountGuard below, called by
// desktop/main.cjs before anything else), and this service acts on THAT id and on no other: a request whose `profileId` differs from the context's is answered `failed` (state: not available) and nothing is read or written.
//   account.state                              -> {view}
//   account.create {email, password}           -> {ok:true, step:'code'} | error: invalid_email | weak_password | not_allowed | offline | rate_limited | storage | failed
//   account.confirm {code}                     -> {ok:true} | error: wrong_code | expired_code | offline | rate_limited | failed
//   account.resend-code                        -> {ok:true} | error: rate_limited | offline | failed
//   account.sign-in {email, password}          -> {ok:true} | error: wrong | key_missing | offline | rate_limited | storage | failed
//   account.start-fresh {email, password}      -> {ok:true} | error: wrong | offline | storage | failed
//   account.forgot-start {email}               -> {ok:true} (always for a well-formed address) | error: invalid_email | offline | rate_limited
//   account.forgot-finish {email, code, password} -> {ok:true, kept} | error: wrong_code | expired_code | weak_password | offline | storage | failed
//   account.change-password {current, password} -> {ok:true} | error: wrong | weak_password | offline | failed
//   account.delete {password}                  -> {ok:true} | error: wrong | offline | failed
//   account.sign-out                           -> {ok:true}
// ROUND 4 (account security; every message below answers `failed` and does nothing while its switch is off: account-config.cjs COMPUTERS_ENABLED / SECURITY_ENABLED, test variables ACIRA_ACCOUNT_COMPUTERS / ACIRA_ACCOUNT_SECURITY):
//   account.computers                          -> {ok:true, computers:[{id, current, name|null, platform, signedInAt, lastSeenAt}], limit:10} | error: offline | rate_limited | failed          (switch COMPUTERS)
//   account.computer-end {id}                  -> {ok:true, ended:'this'|'other'} | error: offline | failed                                                                                   (COMPUTERS)
//   account.security                           -> {ok:true, security:{twoStep, authenticators:[{id,name}], recovery:null|{madeAt}}} | error: offline | failed                                  (SECURITY)
//   account.sign-in / account.start-fresh      -> a person who has a second step is asked for it: {ok:true, step:'second'} (view.pending 'second'; the first session and the keys wait in memory ONLY, 10 minutes)
//   account.second-step {code}                 -> {ok:true} | error: wrong_code | expired_code | offline | rate_limited | key_missing | storage | failed
//   account.two-step-start {password}          -> {ok:true, step:'scan', secret, uri, qr} | error: wrong | offline | rate_limited | failed   (adding a second authenticator is the same call)
//   account.two-step-confirm {code}            -> {ok:true} | error: wrong_code | expired_code | offline | rate_limited | storage | failed     (every OTHER session of the account ends)
//   account.two-step-cancel                    -> {ok:true}
//   account.two-step-off {password}            -> {ok:true} | error: wrong | offline | rate_limited | failed
//   account.recovery-make {password}           -> {ok:true, words:[12], ask:[3 positions]} | error: wrong | offline | rate_limited | failed      (nothing is stored on the server yet)
//   account.recovery-confirm {password, answers} -> {ok:true} | error: wrong_words | expired_key | wrong | offline | rate_limited | failed      (answers: the three asked words, in order, separated by spaces)
//   account.recovery-remove {password}         -> {ok:true} | error: wrong | offline | rate_limited | failed
//   account.forgot-finish {..., recovery?, second?} -> also: second_step (the account has a second step: type its code and send again; the mailed code is held for 10 minutes), wrong_second, wrong_recovery
//   `accounts.twoStepOn(profileId)`: true when SECURITY is on, the profile is signed in and the account has a verified second step (a cached answer of the sign-in service: sign-in, refresh and getUser carry it; no request is made to answer).
const crypto = require('node:crypto');
const fs = require('node:fs');
const account = require('./account-crypto.cjs');
const { createAccountClient, EXPIRY_MARGIN, claimsOf } = require('./account-client.cjs');
const { createAccountStore } = require('./account-store.cjs');
const { accountConfig, computersEnabled, securityEnabled } = require('./account-config.cjs');
const os = require('node:os');

const FIELDS = {
  state: [], create: ['email', 'password'], confirm: ['code'], resendCode: [], signIn: ['email', 'password'], startFresh: ['email', 'password'], forgotStart: ['email'], forgotFinish: ['email', 'code', 'password', 'recovery', 'second'],
  changePassword: ['current', 'password'], delete: ['password'], signOut: [],
  secondStep: ['code'], computers: [], computerEnd: ['id'], security: [], twoStepStart: ['password'], twoStepConfirm: ['code'], twoStepCancel: [], twoStepOff: ['password'],
  recoveryMake: ['password'], recoveryConfirm: ['password', 'answers'], recoveryRemove: ['password'],
};
/** Fields a route may carry without having to: forgot-finish's recovery words and second-step code (only a person who has them sends them). */
const OPTIONAL = { forgotFinish: ['recovery', 'second'] };
const NOTHING = Object.freeze({ available: false, signedIn: false, email: null, busy: false, problem: null, pending: null });
/**
 * Main's check, made before an `account.*` request goes anywhere: the request must name the window's ACTIVE profile (the same rule as the `acira:extensions` check). Returns null when it does, else the
 * answer to send back ({account:{ok:false, error:'failed', view}}; `account.state` gets only the not-available view). No profile is read or written for a refused request.
 */
function accountGuard(request, activeProfileId) {
  if (!request || typeof request !== 'object' || typeof request.type !== 'string' || !request.type.startsWith('account.')) return null;
  if (typeof request.profileId === 'string' && request.profileId && request.profileId === activeProfileId) return null;
  return { account: request.type === 'account.state' ? { view: { ...NOTHING } } : { ok: false, error: 'failed', view: { ...NOTHING } } };
}
const ROUTES = {
  'account.state': 'state', 'account.create': 'create', 'account.confirm': 'confirm', 'account.resend-code': 'resendCode', 'account.sign-in': 'signIn', 'account.start-fresh': 'startFresh',
  'account.forgot-start': 'forgotStart', 'account.forgot-finish': 'forgotFinish', 'account.change-password': 'changePassword', 'account.delete': 'delete', 'account.sign-out': 'signOut',
  'account.second-step': 'secondStep', 'account.computers': 'computers', 'account.computer-end': 'computerEnd', 'account.security': 'security', 'account.two-step-start': 'twoStepStart',
  'account.two-step-confirm': 'twoStepConfirm', 'account.two-step-cancel': 'twoStepCancel', 'account.two-step-off': 'twoStepOff', 'account.recovery-make': 'recoveryMake',
  'account.recovery-confirm': 'recoveryConfirm', 'account.recovery-remove': 'recoveryRemove',
};
const fail = (message) => { throw new Error(message); };
/** A pending create's keys live this long; a mailed code is good this long (the service's `otp_expiry`, 600 s). */
const PENDING_MS = 10 * 60 * 1000, CODE_MS = 10 * 60 * 1000, MAX_RECOVERIES = 32;
/** How long a proof that the session is alive (a good refresh, a new session or a getUser) is trusted by the sync engine's token call. */
const CHECK_MS = 5 * 60 * 1000;
/** The six digits of a mailed code (spaces ignored), or null. */
const digitsOf = (code) => { const value = String(code ?? '').replace(/\s+/g, ''); return /^[0-9]{6}$/.test(value) ? value : null; };

function createAccountService({
  directory, keys = null, config = accountConfig(), send, sign = () => null, holdsCertificate = () => false, eligible = () => true, sessionFor = () => null, routed = () => true,
  tell = () => {}, now = Date.now, random = crypto.randomBytes, fileSystem = fs, onWarning = () => {}, setTimer = setTimeout, clearTimer = clearTimeout,
  // round 4: the two switches (functions, asked every time), this computer's name and system (for "Your computers")
  computersOn = computersEnabled, securityOn = securityEnabled, deviceName = () => { try { return os.hostname(); } catch { return ''; } }, platform = process.platform,
}) {
  const store = createAccountStore({ dir: directory, keys, fileSystem });
  const client = createAccountClient({ config, send, now });
  const live = new Map();     // profile id -> {accessToken, expiresAt}: in memory only
  const proven = new Map();   // profile id -> when the sign-in service last showed the session alive (a refresh, a new session or getUser): in memory only
  const problems = new Map(); // profile id -> 'offline' after a call that nothing answered, until one succeeds
  const busy = new Set();
  const queues = new Map();   // profile id -> the end of its running chain of requests
  const pending = new Map();  // profile id -> {email, authKey, wrapKey, codeAt, createdAt, timer, verified}: a create waiting for its code. MEMORY ONLY (see the rules above).
  const recoveries = new Map(); // address -> when its reset code was asked for (memory only, so a code that is too old can be told from a wrong one)
  const enrolling = new Map();  // profile id -> {factorId, createdAt}: a second authenticator waiting for its first code (round 4; memory only)
  const keyPending = new Map(); // profile id -> {bytes, words, ask, createdAt}: a recovery key shown and not yet confirmed (round 4; MEMORY ONLY, never on disk; wiped after 10 minutes, on use, on sign-out and on quit)
  const resetHeld = new Map();  // profile id -> {email, session, createdAt}: a forgotten-password session that is waiting for the second-step code or for the right recovery words (memory only, 10 minutes)
  const notify = (profileId) => { try { tell(profileId); } catch { /* a closed window */ } };

  /** Runs `job` after the profile's earlier requests. */
  function inLine(profileId, job) {
    const run = (queues.get(profileId) || Promise.resolve()).then(job, job);
    const tail = run.catch(() => {}).then(() => { if (queues.get(profileId) === tail) queues.delete(profileId); });
    queues.set(profileId, tail);
    return run;
  }
  /** A request that changes things: the view is "busy" while it runs; the answer's view is read once it has ended. */
  async function exclusive(ctx, job) {
    const profileId = ctx.profileId;
    const result = await inLine(profileId, async () => {
      busy.add(profileId); notify(profileId);
      try { return await job(); } finally { busy.delete(profileId); }
    });
    notify(profileId);
    return { ...result, view: view(ctx) };
  }

  // ---- the pending create ------------------------------------------------------------------------------------------------------------------------------------------------------------------
  function dropPending(profileId, { announce = false } = {}) {
    const entry = pending.get(profileId);
    if (!entry) return;
    pending.delete(profileId);
    try { clearTimer(entry.timer); } catch { /* already gone */ }
    entry.wrapKey.fill(0);
    entry.authKey = null; entry.verified = null; entry.session = null;
    if (announce) notify(profileId);
  }
  /** Everything round 4 keeps in memory for a profile (a waiting authenticator, an unconfirmed recovery key, a held reset session) is dropped and its secrets wiped. */
  function dropSecurityMemory(profileId) {
    const key = keyPending.get(profileId);
    if (key) { key.bytes.fill(0); key.words = null; keyPending.delete(profileId); }
    enrolling.delete(profileId); resetHeld.delete(profileId);
  }
  const keyOf = (profileId) => { const entry = keyPending.get(profileId); if (!entry) return null; if (now() - entry.createdAt >= PENDING_MS) { dropSecurityMemory(profileId); return null; } return entry; };
  const heldOf = (profileId, email) => { const entry = resetHeld.get(profileId); if (!entry) return null; if (now() - entry.createdAt >= PENDING_MS || entry.email !== email) { resetHeld.delete(profileId); return null; } return entry; };
  /** The profile's pending create, or null (one older than 10 minutes is dropped here, whether or not its timer has run). */
  function pendingOf(profileId) {
    const entry = pending.get(profileId);
    if (!entry) return null;
    if (now() - entry.createdAt >= PENDING_MS) { dropPending(profileId, { announce: true }); return null; }
    return entry;
  }
  function holdPending(profileId, entry) {
    dropPending(profileId);
    const timer = setTimer(() => { if (pending.get(profileId) === entry) dropPending(profileId, { announce: true }); }, PENDING_MS);
    timer?.unref?.();
    pending.set(profileId, Object.assign(entry, { timer, createdAt: now(), codeAt: now(), verified: null }));
  }
  const noteRecovery = (email) => {
    for (const [name, at] of recoveries) if (now() - at >= CODE_MS) recoveries.delete(name);
    recoveries.delete(email); recoveries.set(email, now());
    while (recoveries.size > MAX_RECOVERIES) recoveries.delete(recoveries.keys().next().value);
  };

  // ---- what is on this computer ---------------------------------------------------------------------------------------------------------------------------------------------------------
  /** The profile's account file: {state:'none'} | {state:'ready', email, userId, kdf}. A file that cannot be read is treated as signed out and removed. */
  function local(profileId) {
    let found;
    try { found = store.read(profileId); } catch { return { state: 'none' }; }
    if (found.state === 'unreadable') { store.remove(profileId); return { state: 'none' }; }
    return found;
  }
  const usable = (ctx) => Boolean(config) && client.available() && Boolean(ctx.profileId) && eligible(ctx) && Boolean(holdsCertificate(ctx.profileId));

  /** What the interface is shown. */
  function view(ctx) {
    const none = { available: false, signedIn: false, email: null, busy: false, problem: null, pending: null };
    if (!config || !ctx || !ctx.profileId || !eligible(ctx)) return none;
    const found = local(ctx.profileId);
    const signedIn = found.state === 'ready';
    const problem = signedIn && !store.protects() ? 'storage' : signedIn && problems.get(ctx.profileId) === 'offline' ? 'offline' : null;
    // While a create waits for its code, `email` is the address the code was sent to (signedIn stays false), so a reopened code sheet can show it; when the pending create is dropped it is null again.
    const waiting = pendingOf(ctx.profileId);
    const base = { available: usable(ctx), signedIn, email: signedIn ? found.email : waiting ? waiting.email : null, busy: busy.has(ctx.profileId), problem, pending: waiting ? (waiting.kind === 'second' ? 'second' : 'code') : null };
    // Round 4: the three extra fields exist ONLY while a switch is on, so a build with both off answers exactly what it always did.
    return computersOn() || securityOn() ? { ...base, computers: computersOn(), security: securityOn(), twoStep: securityOn() && signedIn && found.twoStep === true } : base;
  }
  const reply = (ctx, ok, error, extra = {}) => ({ ok, ...(ok ? extra : { error }), view: view(ctx) });
  const linkOf = (ctx) => { const session = sessionFor(ctx); return routed(session) ? { session } : null; };

  const forgetLocal = (profileId) => { live.delete(profileId); proven.delete(profileId); problems.delete(profileId); store.remove(profileId); };
  /** A session this computer holds now: its access token is kept in memory and the session counts as just proven alive. */
  const holdLive = (profileId, accessToken, expiresAt) => { live.set(profileId, { accessToken, expiresAt }); proven.set(profileId, now()); };
  /** Notes whether the last call reached the service: the view's `problem` is 'offline' after one that nothing answered, until one succeeds (and the interface is told when that changes). */
  const seen = (profileId, result) => {
    const before = problems.get(profileId);
    if (result && result.error === 'offline') problems.set(profileId, 'offline'); else if (result && result.ok) problems.delete(profileId);
    if (problems.get(profileId) !== before) notify(profileId);
    return result;
  };

  /** A good access token for the profile: the one in memory while it has more than 60 s left, else a refresh (the new refresh token is saved before anything uses the access token). */
  async function accessToken(profileId, session, force = false) {
    const current = live.get(profileId);
    if (current && !force && current.expiresAt - now() > EXPIRY_MARGIN) return { ok: true, token: current.accessToken };
    const secrets = store.secrets(profileId);
    if (!secrets) return { ok: false, error: 'storage' };
    try {
      const made = await client.refresh(secrets.refreshToken, session);
      if (!made.ok) {
        // ONLY the service's own "this session is over" answers (client.refresh: `gone`) end it here: the local file goes; the password signs in again (the data key comes back from the service).
        // Anything else (nothing answered, a bare 401, a server fault) is `offline` and wipes nothing.
        if (made.error === 'gone') { forgetLocal(profileId); return { ok: false, error: 'expired' }; }
        return made;
      }
      if (!store.setRefreshToken(profileId, made.session.refreshToken)) return { ok: false, error: 'storage' };
      if (securityOn() && made.session.twoStep !== undefined) store.setTwoStep(profileId, made.session.twoStep);
      holdLive(profileId, made.session.accessToken, made.session.expiresAt);
      return { ok: true, token: made.session.accessToken };
    } finally { secrets.dataKey.fill(0); }
  }
  /** One authorised call; when the service says the access token is no good, one refresh and one more try. */
  async function authed(profileId, session, call) {
    let got = await accessToken(profileId, session);
    if (!got.ok) return seen(profileId, got);
    let result = await call(got.token);
    if (!result.ok && result.error === 'expired') {
      got = await accessToken(profileId, session, true);
      if (!got.ok) return seen(profileId, got);
      result = await call(got.token);
    }
    // A key function answers "refused" both for a request it will not do and for a token whose account no longer exists. The service's own refresh says which: when the session is over it answers
    // with one of its "this session is gone" codes (and the local file goes, as for any refresh); when it succeeds the account is there and the refusal stands.
    if (!result.ok && result.error === 'refused') {
      const settled = await accessToken(profileId, session, true);
      if (!settled.ok) return seen(profileId, settled);
    }
    return seen(profileId, result);
  }

  /**
   * A good access token for the profile whose session the sign-in service has just been asked about. The table service goes on honouring an access token after the sign-in service ended its session, so
   * `GET /auth/v1/user` is the only thing that says. `force` asks now (the start of a request that reads or writes the account); otherwise only when the last proof is older than CHECK_MS.
   * {ok:true, token}; {ok:false, error:'signed-out'} when the service says the session is over (the local account is forgotten, as for a refused refresh); anything else that fails is the token call's own
   * answer (offline, expired, storage), and a getUser that cannot be answered (offline, a fault, a bare 401) wipes nothing and lets the request go on.
   */
  async function liveToken(profileId, session, { force = false } = {}) {
    const got = await accessToken(profileId, session);
    if (!got.ok) return got;
    if (!force && now() - (proven.get(profileId) ?? -Infinity) < CHECK_MS) return got;
    const asked = await client.getUser(got.token, session);
    if (asked.ok) { proven.set(profileId, now()); if (securityOn() && asked.factors) store.setTwoStep(profileId, asked.factors.some((f) => f.verified)); return got; }
    if (asked.error === 'gone') { forgetLocal(profileId); return { ok: false, error: 'signed-out' }; }
    return got;
  }
  /** The start of an operation on the account: true when the local account is gone (the service ended the session, or the refresh was refused): the caller answers as signed out and touches nothing. */
  async function sessionEnded(profileId, session) {
    if (local(profileId).state !== 'ready') return false;
    const got = await liveToken(profileId, session, { force: true });
    return !got.ok && (got.error === 'signed-out' || got.error === 'expired');
  }

  /** The unlocked data key of the profile's account (a copy the caller wipes), or null. For the sync feature to come; never sent anywhere. */
  function dataKeyOf(profileId) { const secrets = store.secrets(profileId); return secrets ? secrets.dataKey : null; }

  /**
   * For the sync engine (round 3): the profile's account session, or null when the profile has none to give (no accounts offered, not an ordinary Insider profile, signed out, no protected storage, an unknown key version,
   * a file with no user id). Otherwise {url, key, userId, keyCheck, dataKey, accessToken}:
   *   url, key     the account service's address and its PUBLIC key (the `apikey` of every call)
   *   userId       the signed-in account's id (the id in the data's authentication)
   *   keyCheck     the account's key check of THIS data key (the 22-character check packages are marked with)
   *   dataKey      a COPY (Buffer, 32 bytes): the caller zeroes it when done; every call gets a new one; it is never logged or kept here
   *   accessToken  async () => a good access token, refreshed on demand (a refresh token is used once, so it runs in the profile's own line of requests, after any request of the interface). Rejects with an Error whose
   *                `code` is 'signed-out' (this computer no longer holds the account), 'expired' (the service ended the session; the local account goes), 'offline', 'storage' or 'failed'. Never logs; never writes the token anywhere.
   */
  function sessionOf(profileId) {
    if (typeof profileId !== 'string' || !profileId) return null;
    const ctx = { profileId, private: false, tor: false };
    if (!usable(ctx) || !store.protects()) return null;
    const found = local(profileId);
    if (found.state !== 'ready' || !found.userId || !knownVersion(found)) return null;
    const secrets = store.secrets(profileId);
    if (!secrets) return null;
    const dataKey = secrets.dataKey;
    let keyCheck;
    try { keyCheck = account.keyCheck(dataKey); } catch { dataKey.fill(0); return null; }
    const coded = (code) => Object.assign(new Error(`The account session is not available (${code}).`), { code });
    return {
      url: config.url, key: config.key, userId: found.userId, keyCheck, dataKey,
      accessToken: () => inLine(profileId, async () => {
        if (local(profileId).state !== 'ready') throw coded('signed-out');
        const link = linkOf({ profileId });
        if (!link) throw coded('offline');
        const got = seen(profileId, await liveToken(profileId, link.session));
        if (!got.ok) throw coded(['offline', 'expired', 'storage', 'signed-out'].includes(got.error) ? got.error : 'failed');
        return got.token;
      }),
    };
  }

  const endSession = async (token, link) => { try { await client.signOut(token, link.session); } catch { /* best effort */ } };
  /** The key rows' own check: every row's version is one this code knows, else nothing is touched. */
  const versionsKnown = (rows) => rows.every((row) => account.kdfKnown(row.kdf));
  /** The data key a password opens: the `password` row, else a `password-next` row (an interrupted change that the person's new password opens). {dataKey, row} or null. */
  function openRows(rows, wrapKey) {
    for (const kind of ['password', 'password-next']) {
      const row = rows.find((item) => item.kind === kind);
      const opened = row ? account.unwrapDataKey(wrapKey, row.wrapped) : null;
      if (opened && account.checkMatches(opened, row.key_check)) return { dataKey: opened, row };
      if (opened) opened.fill(0);
    }
    return null;
  }

  /**
   * Steps shared by sign-in and start-fresh once the service has given a session: read the key rows, open the data key with this password, keep the result on this computer. NEVER makes a data key on
   * its own: no row to open is `key_missing` (and, only in `fresh` mode, which is the person's own yes, a new key replaces the rows through account_fresh). `derived` belongs to the caller.
   * Resolves {ok} or {ok:false, error}; a session that is not kept is ended again, so nothing is half done.
   */
  async function establish(ctx, email, derived, made, link, { fresh = false } = {}) {
    const profileId = ctx.profileId, token = made.accessToken;
    const rows = await client.readKeys(token, link.session);
    if (!rows.ok) { await endSession(token, link); return rows; }
    if (!versionsKnown(rows.rows)) { await endSession(token, link); return { ok: false, error: 'failed' }; }
    let opened = openRows(rows.rows, derived.wrapKey), dataKey = opened?.dataKey || null, kdf = opened?.row.kdf ?? account.KDF_CURRENT;
    if (!dataKey) {
      const mine = rows.rows.some((row) => row.kind === 'password' || row.kind === 'password-next');
      // Rows that this password cannot open are never replaced by a sign-in; no row to open means the person decides (key_missing), and only `fresh` makes a new key.
      if (!fresh) { await endSession(token, link); return { ok: false, error: mine ? 'failed' : 'key_missing' }; }
      dataKey = account.newDataKey(random); kdf = account.KDF_CURRENT; opened = null;
      const made2 = await client.fresh(token, derived.authKey, account.wrapDataKey(derived.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session);
      if (!made2.ok) { dataKey.fill(0); await endSession(token, link); return made2; }
    }
    try {
      try { store.write(profileId, { email, userId: made.userId, kdf, refreshToken: made.refreshToken, dataKey, twoStep: securityOn() && made.twoStep === true }); } catch (error) {
        await endSession(token, link);
        return { ok: false, error: error?.code === 'storage' ? 'storage' : 'failed' };
      }
      holdLive(profileId, made.accessToken, made.expiresAt);
      problems.delete(profileId);
      await nameThisComputer(token, made, link, dataKey);
      // An earlier password change that got as far as the new password but not its promotion: this password (the new one) opened the `password-next` row, so the change is finished now (best effort:
      // the next sign-in tries again, and any computer that knows the new password reads the data key from `password-next` meanwhile).
      if (opened && opened.row.kind === 'password-next') { try { await client.keyPromote(token, derived.authKey, link.session); } catch { /* the next sign-in tries again */ } }
      return { ok: true };
    } finally { dataKey.fill(0); }
  }

  const plainError = (result, allowed) => (allowed.includes(result.error) ? result.error : 'failed');
  /** The error a refused mailed code stands for: the service says only "wrong or too old"; our own clock says which. */
  const codeError = (result, since, allowed) => {
    if (result.error === 'bad_code') return since !== undefined && now() - since >= CODE_MS ? 'expired_code' : 'wrong_code';
    return plainError(result, allowed);
  };
  /** A derived-key step that cannot run because the version is not known: nothing is sent and nothing changes. */
  const knownVersion = (found) => account.kdfKnown(found.kdf);

  // ---- round 4 helpers --------------------------------------------------------------------------------------------------------------------------------------------------------------------
  const platformName = () => (platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : 'other');
  const platformOfAgent = (agent) => (/mac|darwin/i.test(agent) ? 'mac' : /windows|win32/i.test(agent) ? 'windows' : /linux/i.test(agent) ? 'linux' : 'other');
  /** Writes this computer's sealed name for the session in `made` (best effort: a failure changes nothing and is never shown). Only while COMPUTERS is on. */
  async function nameThisComputer(token, made, link, dataKey) {
    if (!computersOn() || !made?.sessionId) return false;
    try {
      const sealed = account.sealLabel(dataKey, { name: deviceName(), platform: platformName() }, random);
      return (await client.nameSession(token, made.sessionId, sealed, link.session)).ok === true;
    } catch { return false; }
  }
  /** `usable` plus the security switch / the computers switch. */
  const securityUsable = (ctx) => usable(ctx) && securityOn();
  const computersUsable = (ctx) => usable(ctx) && computersOn();
  /**
   * A typed password proved to the sign-in service with a sign-in call (a wrong one changes nothing); that session is only the proof and is ended again. {ok:true, derived} (the caller wipes `derived.wrapKey`)
   * or {ok:false, error}. The account's own key version is used.
   */
  async function provePassword(found, password, link) {
    const derived = await account.deriveKeys(password, found.email, found.kdf);
    const proof = await client.signIn(found.email, derived.authKey, link.session);
    if (!proof.ok) { derived.wrapKey.fill(0); return { ok: false, error: plainError(proof, ['wrong', 'offline', 'rate_limited']) }; }
    await endSession(proof.session.accessToken, link);
    return { ok: true, derived };
  }
  /** A session at `aal1` of a person with a second step, and the six digits: the first factor that accepts them gives the session at `aal2`. {ok, session} or {ok:false, error: wrong_code | offline | rate_limited | failed}. */
  async function upgradeSession(session, digits, link) {
    const factors = (session.factors || []).filter((factor) => factor.verified);
    if (!factors.length) return { ok: false, error: 'failed' };
    for (const factor of factors) {
      const challenge = await client.mfaChallenge(session.accessToken, factor.id, link.session);
      if (!challenge.ok) return { ok: false, error: ['offline', 'rate_limited'].includes(challenge.error) ? challenge.error : 'failed' };
      const verified = await client.mfaVerify(session.accessToken, factor.id, challenge.challengeId, digits, link.session);
      if (verified.ok) return verified;
      if (verified.error !== 'bad_code') return { ok: false, error: ['offline', 'rate_limited'].includes(verified.error) ? verified.error : 'failed' };
    }
    return { ok: false, error: 'wrong_code' };
  }
  const holdReset = (profileId, email, session) => { resetHeld.set(profileId, { email, session, createdAt: now() }); };

  const handlers = {
    state: (ctx) => ({ view: view(ctx) }),

    async create(ctx, { email, password }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const mail = account.normalizeEmail(email);
      if (!account.validEmail(mail)) return reply(ctx, false, 'invalid_email');
      if (account.passwordProblem(password, mail)) return reply(ctx, false, 'weak_password');
      if (!store.protects()) return reply(ctx, false, 'storage');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null, kept = false;
        try {
          derived = await account.deriveKeys(password, mail);
          // The account is made UNCONFIRMED by the signed, Insider-only function (public sign-up is off), which has the service mail a 6-digit code. Its answer is the same for a new address, one that
          // is waiting for its code and one that already has an account.
          const created = await client.createAccount(mail, derived.authKey, (url, body) => sign(ctx.profileId, { method: 'POST', url, body }), link.session);
          if (!created.ok) return reply(ctx, false, plainError(created, ['not_allowed', 'offline', 'rate_limited']));
          holdPending(ctx.profileId, { email: mail, authKey: derived.authKey, wrapKey: derived.wrapKey });
          kept = true;
          return reply(ctx, true, undefined, { step: 'code' });
        } catch (error) { onWarning(`Account: create stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { if (!kept) derived?.wrapKey.fill(0); }
      });
    },

    async confirm(ctx, { code }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      if (!pendingOf(ctx.profileId)) return reply(ctx, false, 'expired_code');
      if (pendingOf(ctx.profileId).kind === 'second') return reply(ctx, false, 'failed'); // a second-step wait is finished by account.second-step
      const digits = digitsOf(code);
      if (!digits) return reply(ctx, false, 'wrong_code');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId, entry = pendingOf(profileId);
        if (!entry) return reply(ctx, false, 'expired_code');
        let dataKey = null;
        try {
          if (!entry.verified) {
            const verified = await client.verify('signup', entry.email, digits, link.session);
            if (!verified.ok) return reply(ctx, false, codeError(verified, entry.codeAt, ['offline', 'rate_limited']));
            entry.verified = verified.session; // the code is used up: a retry after a later failure goes on from here
          }
          const made = entry.verified, token = made.accessToken;
          dataKey = account.newDataKey(random);
          let put = await client.keyPut(token, entry.authKey, 'password', account.wrapDataKey(entry.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session);
          if (!put.ok && put.error === 'refused') {
            // A `password` row is already there: an earlier try wrote it but its answer was lost. The same password opens it, so that data key is the account's.
            const rows = await client.readKeys(token, link.session), opened = rows.ok && versionsKnown(rows.rows) ? openRows(rows.rows, entry.wrapKey) : null;
            if (opened) { dataKey.fill(0); dataKey = opened.dataKey; put = { ok: true }; }
          }
          if (!put.ok && put.error === 'wrong') { await endSession(token, link); dropPending(profileId); return reply(ctx, false, 'failed'); } // the address was already waiting under another password: Forgot password sets this one
          if (!put.ok) return reply(ctx, false, plainError(put, ['offline', 'rate_limited'])); // the pending keys and the session stay: pressing Confirm again goes on from here
          try { store.write(profileId, { email: entry.email, userId: made.userId, kdf: account.KDF_CURRENT, refreshToken: made.refreshToken, dataKey }); } catch (error) {
            await endSession(token, link); dropPending(profileId);
            onWarning(`Account: create could not be kept (${error?.code || 'error'}).`);
            return reply(ctx, false, 'failed'); // the account exists with its key: signing in works
          }
          holdLive(profileId, made.accessToken, made.expiresAt);
          problems.delete(profileId);
          await nameThisComputer(token, made, link, dataKey);
          dropPending(profileId);
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: confirm stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { dataKey?.fill(0); }
      });
    },

    async resendCode(ctx) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      if (!pendingOf(ctx.profileId)) return reply(ctx, false, 'failed');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const entry = pendingOf(ctx.profileId);
        if (!entry || entry.verified || entry.kind === 'second') return reply(ctx, false, 'failed');
        const sent = await client.resend(entry.email, link.session);
        if (!sent.ok) return reply(ctx, false, plainError(sent, ['rate_limited', 'offline']));
        entry.codeAt = now();
        return reply(ctx, true);
      });
    },

    async signIn(ctx, { email, password }) { return signInOrFresh(ctx, email, password, false); },
    async startFresh(ctx, { email, password }) { return signInOrFresh(ctx, email, password, true); },

    async signOut(ctx) {
      if (!ctx || !ctx.profileId || !eligible(ctx)) return reply(ctx || {}, true);
      return exclusive(ctx, async () => {
        // The service is told when it can be (best effort, never waited on for long); this computer forgets at once either way, and so does a create that was waiting for its code.
        const link = linkOf(ctx), current = live.get(ctx.profileId);
        if (link && current && client.available()) { try { await client.signOut(current.accessToken, link.session); } catch { /* best effort */ } }
        dropPending(ctx.profileId); dropSecurityMemory(ctx.profileId);
        forgetLocal(ctx.profileId);
        return reply(ctx, true);
      });
    },

    async forgotStart(ctx, { email }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const mail = account.normalizeEmail(email);
      if (!account.validEmail(mail)) return reply(ctx, false, 'invalid_email');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const sent = await client.recover(mail, link.session);
        // The answer is the same whether or not the address has an account: only "nothing answered" and "too many" are told.
        if (!sent.ok && (sent.error === 'offline' || sent.error === 'rate_limited')) return reply(ctx, false, sent.error);
        noteRecovery(mail);
        return reply(ctx, true);
      });
    },

    async forgotFinish(ctx, { email, code, password, recovery, second }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const mail = account.normalizeEmail(email);
      if (!account.validEmail(mail)) return reply(ctx, false, 'failed');
      if (account.passwordProblem(password, mail)) return reply(ctx, false, 'weak_password');
      // Round 4: a session the mailed code already gave, waiting for the second-step code or for the right recovery words, is used again (the mailed code is used up).
      const held = securityOn() ? heldOf(ctx.profileId, mail) : null;
      const digits = digitsOf(code);
      if (!digits && !held) return reply(ctx, false, 'wrong_code');
      if (!store.protects()) return reply(ctx, false, 'storage');
      const here = local(ctx.profileId);
      if (here.state === 'ready' && here.email !== mail) return reply(ctx, false, 'failed'); // another account is signed in on this profile
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        let derived = null, dataKey = null, token = null, recoveryBytes = null, recoveredKey = null, session = null;
        try {
          derived = await account.deriveKeys(password, mail);
          if (held) session = held.session;
          else {
            const verified = await client.verify('recovery', mail, digits, link.session);
            if (!verified.ok) return reply(ctx, false, codeError(verified, recoveries.get(mail), ['offline']));
            session = verified.session;
            recoveries.delete(mail);
          }
          token = session.accessToken;
          // 0a. a person with a second step must give its code before anything of the account is touched (the service's own rule: the session the mailed code gave is not enough).
          if (securityOn() && session.twoStep === true && session.aal !== 'aal2') {
            const given = digitsOf(second);
            if (!given) { holdReset(profileId, mail, session); return reply(ctx, false, 'second_step'); }
            const upgraded = await upgradeSession(session, given, link);
            if (!upgraded.ok) { holdReset(profileId, mail, session); return reply(ctx, false, upgraded.error === 'wrong_code' ? 'wrong_second' : upgraded.error); }
            session = upgraded.session; token = session.accessToken;
          }
          // 0b. the recovery key, when the person typed one: it must open the account's recovery copy BEFORE the password is changed (a wrong key changes nothing and the session is kept to try again).
          const words = securityOn() && typeof recovery === 'string' ? recovery.trim() : '';
          if (words) {
            recoveryBytes = account.recoveryFromWords(words);
            if (!recoveryBytes) { holdReset(profileId, mail, session); return reply(ctx, false, 'wrong_recovery'); }
            const rows = await client.readKeys(token, link.session);
            if (!rows.ok) { holdReset(profileId, mail, session); return reply(ctx, false, plainError(rows, ['offline'])); }
            const row = rows.rows.find((item) => item.kind === 'recovery');
            const recoverKey = account.recoveryKey(recoveryBytes);
            const opened = row && account.kdfKnown(row.kdf) ? account.unwrapDataKey(recoverKey, row.wrapped) : null;
            recoverKey.fill(0);
            if (!opened || !account.checkMatches(opened, row.key_check)) { opened?.fill(0); holdReset(profileId, mail, session); return reply(ctx, false, 'wrong_recovery'); }
            recoveredKey = opened;
          }
          resetHeld.delete(profileId);
          // 1. the new sign-in value, with the session the code gave
          const changed = await client.changePassword(token, derived.authKey, link.session);
          if (!changed.ok) { await endSession(token, link); return reply(ctx, false, plainError(changed, ['offline', 'weak_password'])); }
          // 2. the data key: the recovery key's copy when the person typed the recovery key, else this computer's own copy when it holds one for this address (kept), else a new one. Either way the service gets ONE
          // `password` row under the new password (and, after a recovery key was used, its `recovery` row again: the fresh copy replaces every row).
          let kept = false;
          const holds = !recoveredKey && here.state === 'ready' && here.email === mail && knownVersion(here) ? store.secrets(profileId) : null;
          if (recoveredKey) { dataKey = recoveredKey; kept = true; } else if (holds) { dataKey = holds.dataKey; kept = true; } else dataKey = account.newDataKey(random);
          const fresh = await client.fresh(token, derived.authKey, account.wrapDataKey(derived.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session);
          if (!fresh.ok) { await endSession(token, link); return reply(ctx, false, plainError(fresh, ['offline'])); } // the password is changed; the person starts the reset again (or signs in) to finish
          if (recoveryBytes) {
            const recoverKey = account.recoveryKey(recoveryBytes);
            try { await client.keyPut(token, derived.authKey, 'recovery', account.wrapDataKey(recoverKey, dataKey, random), account.keyCheck(dataKey), link.session); } catch { /* the recovery key stays usable once re-made */ } finally { recoverKey.fill(0); }
          }
          // 3. keep the session here, then end every other session of the account
          let stored = true;
          try { store.write(profileId, { email: mail, userId: session.userId, kdf: account.KDF_CURRENT, refreshToken: session.refreshToken, dataKey, twoStep: securityOn() && session.twoStep === true }); } catch { stored = false; }
          let others = await client.signOutOthers(token, link.session);
          if (!others.ok) others = await client.signOutOthers(token, link.session); // once more; the password and the lock are already new either way
          if (!stored) { await endSession(token, link); live.delete(profileId); return reply(ctx, false, 'storage'); }
          holdLive(profileId, session.accessToken, session.expiresAt);
          problems.delete(profileId);
          await nameThisComputer(token, session, link, dataKey);
          return reply(ctx, true, undefined, { kept });
        } catch (error) { onWarning(`Account: reset stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); dataKey?.fill(0); recoveredKey?.fill(0); recoveryBytes?.fill(0); }
      });
    },

    async changePassword(ctx, { current, password }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (!current) return reply(ctx, false, 'wrong');
      if (account.passwordProblem(password, found.email)) return reply(ctx, false, 'weak_password');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId, call = (job) => authed(profileId, link.session, job);
        let before = null, after = null, dataKey = null, proofToken = null, othersEnded = false;
        const mapped = (result, allowed) => { if (result.error === 'offline') problems.set(profileId, 'offline'); return reply(ctx, false, plainError(result, allowed)); };
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed'); // another computer's reset ended this session: signed out, nothing read or written
          const secrets = store.secrets(profileId);
          if (!secrets) return reply(ctx, false, 'failed');
          dataKey = secrets.dataKey;
          before = await account.deriveKeys(current, found.email, found.kdf);
          // The typed current password is PROVED by a sign-in call (a wrong one changes nothing). That session is only the proof: it is ended with the others below, or at once when the change stops.
          const proof = await client.signIn(found.email, before.authKey, link.session);
          if (!proof.ok) return mapped(proof, ['wrong', 'offline']);
          proofToken = proof.session.accessToken;
          after = await account.deriveKeys(password, found.email);
          // This computer's data key must be the one the account holds: a change never writes a stale copy over a newer one.
          const rows = await call((token) => client.readKeys(token, link.session));
          if (!rows.ok) return mapped(rows, ['offline']);
          if (!versionsKnown(rows.rows) || !rows.rows.some((row) => account.checkMatches(dataKey, row.key_check))) return reply(ctx, false, 'failed');
          // 1. the data key locked under the NEW password, stored beside the old lock (the server checks the current password); 2. the password; 3. the new lock becomes THE lock.
          const wrote = await call((token) => client.keyPut(token, before.authKey, 'password-next', account.wrapDataKey(after.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session));
          if (!wrote.ok) return mapped(wrote, ['wrong', 'offline']);
          const changed = await call((token) => client.changePassword(token, after.authKey, link.session));
          if (!changed.ok) return mapped(changed, ['offline', 'weak_password']); // nothing else needs undoing: `password-next` is only a spare lock the next change replaces
          // From here the new password is THE password. Whatever fails below is finished by the next sign-in (a `password-next` row that the new password opens is promoted then).
          await call((token) => client.keyPromote(token, after.authKey, link.session));
          const others = await call((token) => client.signOutOthers(token, link.session));
          othersEnded = others.ok === true;
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: password change stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally {
          if (proofToken && !othersEnded) await endSession(proofToken, link);
          before?.wrapKey.fill(0); after?.wrapKey.fill(0); dataKey?.fill(0);
        }
      });
    },

    async delete(ctx, { password }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (typeof password !== 'string' || !password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null;
        try {
          if (await sessionEnded(ctx.profileId, link.session)) return reply(ctx, false, 'failed'); // the session is over: this computer is signed out, nothing is sent
          derived = await account.deriveKeys(password, found.email, found.kdf);
          // The typed password is proved to the service with a sign-in; the account is then deleted by the function that checks it again on the server.
          const proved = await client.signIn(found.email, derived.authKey, link.session);
          if (!proved.ok) return reply(ctx, false, plainError(proved, ['wrong', 'offline']));
          // A person with a second step: the proof session is only at aal1, and the server's functions want aal2: the live session (given its code at sign-in) makes the call.
          let deleteToken = proved.session.accessToken;
          if (securityOn() && proved.session.twoStep === true) {
            const got = await accessToken(ctx.profileId, link.session);
            if (!got.ok) return reply(ctx, false, plainError(got, ['offline']));
            deleteToken = got.token;
          }
          const deleted = await client.deleteAccount(deleteToken, derived.authKey, link.session);
          if (!deleted.ok) return reply(ctx, false, plainError(deleted, ['wrong', 'offline']));
          dropPending(ctx.profileId); dropSecurityMemory(ctx.profileId);
          forgetLocal(ctx.profileId);
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: delete stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); }
      });
    },

    // ---- round 4: the second step at sign-in ----------------------------------------------------------------------------------------------------------------------------------------------
    async secondStep(ctx, { code }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const first = pendingOf(ctx.profileId);
      if (!first || first.kind !== 'second') return reply(ctx, false, 'expired_code');
      const digits = digitsOf(code);
      if (!digits) return reply(ctx, false, 'wrong_code');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId, entry = pendingOf(profileId);
        if (!entry || entry.kind !== 'second') return reply(ctx, false, 'expired_code');
        try {
          const upgraded = await upgradeSession(entry.session, digits, link);
          if (!upgraded.ok) return reply(ctx, false, upgraded.error); // a wrong code keeps the wait: the person tries again (the service limits tries)
          const fresh = entry.fresh === true;
          const done = await establish(ctx, entry.email, { authKey: entry.authKey, wrapKey: entry.wrapKey }, upgraded.session, link, { fresh });
          dropPending(profileId); // the session was either kept or ended again by establish: either way the wait is over
          return done.ok ? reply(ctx, true) : reply(ctx, false, plainError(done, fresh ? ['wrong', 'offline', 'storage'] : ['wrong', 'key_missing', 'offline', 'rate_limited', 'storage']));
        } catch (error) { onWarning(`Account: second step stopped (${error?.code || 'error'}).`); dropPending(profileId); return reply(ctx, false, 'failed'); }
      });
    },

    // ---- round 4: Your computers -----------------------------------------------------------------------------------------------------------------------------------------------------------
    async computers(ctx) {
      if (!computersUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return inLine(ctx.profileId, async () => {
        const profileId = ctx.profileId;
        let dataKey = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          const listed = await authed(profileId, link.session, (token) => client.sessions(token, link.session));
          if (!listed.ok) return reply(ctx, false, plainError(listed, ['offline', 'rate_limited']));
          const secrets = store.secrets(profileId);
          if (!secrets) return reply(ctx, false, 'failed');
          dataKey = secrets.dataKey;
          const rows = [];
          for (const row of listed.sessions) {
            let opened = row.label ? account.openLabel(dataKey, row.label) : null;
            // This computer's own session with no name yet (it signed in before the list existed): it is named now, once.
            if (!opened && row.current && row.createdAt) {
              const got = await accessToken(profileId, link.session);
              if (got.ok && await nameThisComputer(got.token, { sessionId: row.id }, link, dataKey)) opened = { name: deviceName() ? [...String(deviceName())].slice(0, 60).join('') : 'Computer', platform: platformName() };
            }
            rows.push({ id: row.id, current: row.current, name: opened ? opened.name : null, platform: opened ? opened.platform : platformOfAgent(row.userAgent), signedInAt: row.createdAt, lastSeenAt: row.updatedAt });
          }
          return reply(ctx, true, undefined, { computers: rows, limit: 10 });
        } catch (error) { onWarning(`Account: computers stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { dataKey?.fill(0); }
      });
    },

    async computerEnd(ctx, { id }) {
      if (!computersUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found) || !/^[0-9a-f-]{36}$/i.test(id)) return reply(ctx, false, 'failed');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          const current = claimsOf(live.get(profileId)?.accessToken).sessionId;
          const ended = await authed(profileId, link.session, (token) => client.endSessionById(token, id, link.session));
          if (!ended.ok) return reply(ctx, false, plainError(ended, ['offline']));
          // The current session was ended: this computer is signed out (its own copies stay), exactly as after Sign out.
          if (current && current === id.toLowerCase()) { dropPending(profileId); dropSecurityMemory(profileId); forgetLocal(profileId); return reply(ctx, true, undefined, { ended: 'this' }); }
          return reply(ctx, true, undefined, { ended: 'other' });
        } catch (error) { onWarning(`Account: end session stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); }
      });
    },

    // ---- round 4: two-step sign-in and the recovery key ---------------------------------------------------------------------------------------------------------------------------------
    async security(ctx) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return inLine(ctx.profileId, async () => {
        const profileId = ctx.profileId;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          const user = await authed(profileId, link.session, (token) => client.getUser(token, link.session));
          if (!user.ok) return reply(ctx, false, plainError(user, ['offline']));
          const dates = await authed(profileId, link.session, (token) => client.keyDates(token, link.session));
          if (!dates.ok) return reply(ctx, false, plainError(dates, ['offline']));
          const factors = (user.factors || []).filter((factor) => factor.verified);
          store.setTwoStep(profileId, factors.length > 0);
          return reply(ctx, true, undefined, { security: { twoStep: factors.length > 0, authenticators: factors.map((factor) => ({ id: factor.id, name: factor.name })), recovery: dates.dates.recovery ? { madeAt: dates.dates.recovery } : null } });
        } catch (error) { onWarning(`Account: security stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); }
      });
    },

    async twoStepStart(ctx, { password }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (!password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        let proved = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          proved = await provePassword(found, password, link);
          if (!proved.ok) return reply(ctx, false, proved.error);
          // An earlier scan that was never confirmed is removed first (the service keeps unverified authenticators until they are removed).
          const waiting = enrolling.get(profileId);
          if (waiting) { enrolling.delete(profileId); try { await authed(profileId, link.session, (token) => client.mfaRemove(token, waiting.factorId, link.session)); } catch { /* best effort */ } }
          const name = `Acira ${random(3).toString('hex')}`;
          const made = await authed(profileId, link.session, (token) => client.mfaEnroll(token, name, link.session));
          if (!made.ok) return reply(ctx, false, plainError(made, ['offline', 'rate_limited']));
          enrolling.set(profileId, { factorId: made.id, createdAt: now() });
          return reply(ctx, true, undefined, { step: 'scan', secret: made.secret, uri: made.uri, qr: made.qr });
        } catch (error) { onWarning(`Account: two-step start stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { proved?.derived?.wrapKey.fill(0); }
      });
    },

    async twoStepConfirm(ctx, { code }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      const waiting0 = enrolling.get(ctx.profileId);
      if (!waiting0 || now() - waiting0.createdAt >= PENDING_MS) { enrolling.delete(ctx.profileId); return reply(ctx, false, 'expired_code'); }
      const digits = digitsOf(code);
      if (!digits) return reply(ctx, false, 'wrong_code');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId, waiting = enrolling.get(profileId);
        if (!waiting) return reply(ctx, false, 'expired_code');
        try {
          const got = await accessToken(profileId, link.session);
          if (!got.ok) return reply(ctx, false, plainError(got, ['offline', 'storage']));
          const challenge = await client.mfaChallenge(got.token, waiting.factorId, link.session);
          if (!challenge.ok) return reply(ctx, false, plainError(challenge, ['offline', 'rate_limited']));
          const verified = await client.mfaVerify(got.token, waiting.factorId, challenge.challengeId, digits, link.session);
          if (!verified.ok) return reply(ctx, false, verified.error === 'bad_code' ? 'wrong_code' : plainError(verified, ['offline', 'rate_limited']));
          // The service answers with a NEW session at aal2: it replaces this computer's (the old refresh token is no longer the one to use).
          const made = verified.session;
          enrolling.delete(profileId);
          const saved = store.setRefreshToken(profileId, made.refreshToken);
          holdLive(profileId, made.accessToken, made.expiresAt);
          store.setTwoStep(profileId, true);
          // Every OTHER session of the account ends: those computers sign in again, and are then asked for the code. (A second attempt if the first gets no answer.)
          let others = await client.signOutOthers(made.accessToken, link.session);
          if (!others.ok) others = await client.signOutOthers(made.accessToken, link.session);
          return saved ? reply(ctx, true) : reply(ctx, false, 'storage');
        } catch (error) { onWarning(`Account: two-step confirm stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); }
      });
    },

    async twoStepCancel(ctx) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const waiting = enrolling.get(ctx.profileId);
      enrolling.delete(ctx.profileId);
      if (!waiting || local(ctx.profileId).state !== 'ready') return reply(ctx, true);
      const link = linkOf(ctx);
      if (!link) return reply(ctx, true);
      return exclusive(ctx, async () => {
        try { await authed(ctx.profileId, link.session, (token) => client.mfaRemove(token, waiting.factorId, link.session)); } catch { /* best effort: an unverified authenticator does nothing */ }
        return reply(ctx, true);
      });
    },

    async twoStepOff(ctx, { password }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (!password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        let proved = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          proved = await provePassword(found, password, link);
          if (!proved.ok) return reply(ctx, false, proved.error);
          const user = await authed(profileId, link.session, (token) => client.getUser(token, link.session));
          if (!user.ok) return reply(ctx, false, plainError(user, ['offline']));
          for (const factor of user.factors || []) {
            const removed = await authed(profileId, link.session, (token) => client.mfaRemove(token, factor.id, link.session));
            if (!removed.ok) return reply(ctx, false, plainError(removed, ['offline', 'rate_limited']));
          }
          enrolling.delete(profileId);
          store.setTwoStep(profileId, false);
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: two-step off stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { proved?.derived?.wrapKey.fill(0); }
      });
    },

    async recoveryMake(ctx, { password }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (!password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        let proved = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          proved = await provePassword(found, password, link);
          if (!proved.ok) return reply(ctx, false, proved.error);
          dropSecurityMemory(profileId);
          // 16 random bytes shown as 12 words; three positions are asked back before anything is stored. Nothing is sent to the server now, and the bytes live in memory only.
          const bytes = account.newRecoveryBytes(random), words = account.recoveryWords(bytes);
          const positions = [...Array(account.RECOVERY_WORDS).keys()], ask = [];
          const draw = random(3);
          for (let index = 0; index < 3; index++) ask.push(positions.splice(draw[index] % positions.length, 1)[0]);
          ask.sort((a, b) => a - b);
          keyPending.set(profileId, { bytes, words, ask, createdAt: now() });
          return reply(ctx, true, undefined, { words: [...words], ask: ask.map((at) => at + 1) });
        } catch (error) { onWarning(`Account: recovery key stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { proved?.derived?.wrapKey.fill(0); }
      });
    },

    async recoveryConfirm(ctx, { password, answers }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      const pending0 = keyOf(ctx.profileId);
      if (!pending0) return reply(ctx, false, 'expired_key');
      const given = String(answers ?? '').normalize('NFKC').toLowerCase().split(/[\s\-_.,·]+/).filter(Boolean);
      if (given.length !== 3 || given.some((word, index) => word !== pending0.words[pending0.ask[index]] || account.recoveryWord(word) === null)) return reply(ctx, false, 'wrong_words');
      if (!password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId, pending = keyOf(profileId);
        if (!pending) return reply(ctx, false, 'expired_key');
        let derived = null, dataKey = null, recoverKey = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          const secrets = store.secrets(profileId);
          if (!secrets) return reply(ctx, false, 'failed');
          dataKey = secrets.dataKey;
          derived = await account.deriveKeys(password, found.email, found.kdf);
          // This computer's data key must be the one the account holds: a recovery copy of a stale key would open nothing useful.
          const rows = await authed(profileId, link.session, (token) => client.readKeys(token, link.session));
          if (!rows.ok) return reply(ctx, false, plainError(rows, ['offline']));
          if (!versionsKnown(rows.rows) || !rows.rows.some((row) => account.checkMatches(dataKey, row.key_check))) return reply(ctx, false, 'failed');
          recoverKey = account.recoveryKey(pending.bytes);
          const put = await authed(profileId, link.session, (token) => client.keyPut(token, derived.authKey, 'recovery', account.wrapDataKey(recoverKey, dataKey, random), account.keyCheck(dataKey), link.session));
          if (!put.ok) return reply(ctx, false, plainError(put, ['wrong', 'offline', 'rate_limited']));
          dropSecurityMemory(profileId);
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: recovery key could not be saved (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); dataKey?.fill(0); recoverKey?.fill(0); }
      });
    },

    async recoveryRemove(ctx, { password }) {
      if (!securityUsable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !knownVersion(found)) return reply(ctx, false, 'failed');
      if (!password) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        const profileId = ctx.profileId;
        let derived = null;
        try {
          if (await sessionEnded(profileId, link.session)) return reply(ctx, false, 'failed');
          derived = await account.deriveKeys(password, found.email, found.kdf);
          const removed = await authed(profileId, link.session, (token) => client.recoveryRemove(token, derived.authKey, link.session));
          if (!removed.ok) return reply(ctx, false, plainError(removed, ['wrong', 'offline', 'rate_limited']));
          dropSecurityMemory(profileId);
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: recovery key removal stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); }
      });
    },
  };

  /** Sign-in, and "start a fresh synced copy" (`fresh`: the same, plus a new data key through account_fresh when there is none this password opens). */
  async function signInOrFresh(ctx, email, password, fresh) {
    if (!usable(ctx)) return reply(ctx, false, 'failed');
    const mail = account.normalizeEmail(email);
    if (!account.validEmail(mail)) return reply(ctx, false, 'wrong');
    if (typeof password !== 'string' || !password) return reply(ctx, false, 'wrong');
    if (!store.protects()) return reply(ctx, false, 'storage');
    const link = linkOf(ctx);
    if (!link) return reply(ctx, false, 'offline');
    const allowed = fresh ? ['wrong', 'offline', 'storage'] : ['wrong', 'key_missing', 'offline', 'rate_limited', 'storage'];
    return exclusive(ctx, async () => {
      let derived = null, kept = false;
      try {
        // An account kept here whose session the service has ended (another computer's reset) is forgotten before a sign-in or a fresh start touches the key rows.
        await sessionEnded(ctx.profileId, link.session);
        derived = await account.deriveKeys(password, mail);
        const signed = await client.signIn(mail, derived.authKey, link.session);
        if (!signed.ok) return reply(ctx, false, plainError(signed, fresh ? ['wrong', 'offline'] : ['wrong', 'rate_limited', 'offline']));
        // Round 4: a person who has a second step is asked for its code right after the password. The first session (at aal1) and the derived keys wait in MEMORY ONLY (10 minutes) until account.second-step
        // gives the session at aal2; nothing is read from the key table before that (it would answer nothing) and nothing is written to disk.
        if (securityOn() && signed.session.twoStep === true && signed.session.aal !== 'aal2') {
          holdPending(ctx.profileId, { kind: 'second', email: mail, authKey: derived.authKey, wrapKey: derived.wrapKey, session: signed.session, fresh });
          kept = true;
          return reply(ctx, true, undefined, { step: 'second' });
        }
        const done = await establish(ctx, mail, derived, signed.session, link, { fresh });
        return done.ok ? reply(ctx, true) : reply(ctx, false, plainError(done, allowed));
      } catch (error) { onWarning(`Account: ${fresh ? 'fresh start' : 'sign-in'} stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { if (!kept) derived?.wrapKey.fill(0); }
    });
  }

  return {
    /** The interface's entry point: `request` {type:'account.*', ...}, `ctx` {profileId, private, tor, windowId, session}. Unknown types and extra fields are refused. Answers {ok?, error?, view}. */
    async handle(request, ctx) {
      if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.type !== 'string' || !Object.hasOwn(ROUTES, request.type)) fail('Unknown account request.');
      const route = ROUTES[request.type];
      for (const key of Object.keys(request)) if (key !== 'type' && key !== 'profileId' && !FIELDS[route].includes(key)) fail('Unexpected account request field.');
      if (typeof request.profileId !== 'string' || !request.profileId || request.profileId.length > 200) fail('profileId must be text.');
      // The service acts on the id the page was opened for. A context for another profile (the window moved on between two steps) is refused: nothing is read, written or sent.
      if (!ctx || request.profileId !== ctx.profileId) return route === 'state' ? { view: { ...NOTHING } } : { ok: false, error: 'failed', view: { ...NOTHING } };
      const optional = OPTIONAL[route] || [];
      for (const key of FIELDS[route]) {
        if (optional.includes(key) && request[key] === undefined) continue;
        if (typeof request[key] !== 'string' || request[key].length > (key === 'email' ? 320 : key === 'code' || key === 'second' ? 40 : key === 'id' ? 80 : 1100)) fail(`${key} must be text.`);
      }
      return handlers[route](ctx || {}, request);
    },
    view, dataKeyOf, sessionFor: sessionOf,
    /** Whether the profile holds an account (for the sync feature). */
    signedIn: (profileId) => local(profileId).state === 'ready',
    /** Round 4, for the sync engine's passwords gate: true only while SECURITY is on, the profile is signed in and the account has a verified second step. A cached answer (sign-in, refresh and getUser carry it): no request is made. */
    twoStepOn: (profileId) => { try { if (!securityOn() || typeof profileId !== 'string') return false; const found = local(profileId); return found.state === 'ready' && found.twoStep === true; } catch { return false; } },
    /** A profile that was removed: its account file goes with it, and so does a create waiting for its code (nothing is sent: the account itself stays). */
    forget(profileId) { try { dropPending(profileId); dropSecurityMemory(profileId); forgetLocal(profileId); } catch (error) { onWarning(`Account: ${error.message}`); } },
    /** The app is quitting: every pending create's keys are wiped and dropped (they were never anywhere else). */
    stop() { for (const profileId of [...pending.keys()]) dropPending(profileId); for (const profileId of [...keyPending.keys(), ...enrolling.keys(), ...resetHeld.keys()]) dropSecurityMemory(profileId); recoveries.clear(); },
    list: () => store.list(),
  };
}

module.exports = { createAccountService, accountGuard, ROUTES, PENDING_MS };
