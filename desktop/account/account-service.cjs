'use strict';
// Launch plan, optional accounts: the account service (email + password), the base of the later sync feature. One service for the whole app, made by the feedback service (feedback-service.cjs
// routes every `account.*` request here, the same way it routes `insider.*`), and answering under `account`.
//
// THE RULES (each tested in tests/account-service.test.cjs and tests/account-secrets.test.cjs):
//  - The password is used once and dropped. It is turned into two keys on this computer (account-crypto.cjs): the authKey (the only thing sent, as the sign-in "password") and the wrapKey
//    (never sent, never written). Neither the password, the authKey, the wrapKey nor the data key is ever logged; nothing here keeps them in an object that outlives the call, with ONE exception:
//    the keys of a create that is waiting for its mailed code (see `pending`).
//  - An account is only for an ordinary profile with the feature configured. A private window, a Tor window or a private profile has none.
//  - TWO CHECKS (Beta 15: with OPEN_TO_EVERYONE on, account-config.cjs, the two are the same and the pass is no longer asked; the rules below are the Insider-only way back). `reachable`: such a profile, with or without an Insider pass. It opens ONLY the way into an account that EXISTS: account.sign-in, the provider sign-in, account.second-step, account.forgot-start / -finish and the
//    first synced copy of an account that has no key row at all. `usable`: reachable AND the profile holds an Insider certificate. Everything else needs it, as before: making an account (create, confirm, resend-code), changing the
//    password, deleting, the computers, the security settings, replacing a synced copy, and the sync engine's session (sessionFor). A profile without the pass that is signed in gives the engine one narrow thing
//    (identitySessionFor): the session of the read-only identity round, which is how the pass the account holds comes back.
//  - ONE ACCOUNT, ONE PROFILE of a computer. Once the service has accepted a sign-in and before anything is read, written or changed, the account's id is looked up in the other profiles' files; found, the new session is ended and the
//    answer is `elsewhere` with that profile's id. Never before the proof: nobody learns whose accounts are here by typing an address.
//  - `forNew: true` (New profile): the profile is made by the window (ctx.makeProfile) at the moment the account is written, never before, and taken away again if the write fails. Cancel leaves nothing.
//  - The service's public sign-up is OFF: `account.create` goes through the account-signup function, SIGNED by the profile's own key and carrying its Insider certificate when it has one (Beta 15: function v2 takes a request without one, under its own caps). The account stays
//    unconfirmed until the 6-digit code the service mails is entered (`account.confirm`), which gives the first session; then the data key is made and its lock written.
//  - PENDING CREATE: the derived keys of a create that waits for its code ({email, authKey, wrapKey}) live in memory ONLY. They are never written to a file or a log, they are dropped after 10 minutes,
//    on sign-out, when the profile is removed and when the app quits (`stop`), and a new create replaces them. The authKey is a string (JavaScript cannot wipe one): it is only ever referenced from
//    that one entry, which is deleted; the wrapKey is a Buffer and is overwritten with zeros.
//  - The authKey is sent only to: the sign-in call, `PUT /auth/v1/user` and the `account_*` functions (Beta 15: no longer to the sign-up function, which gets a throwaway value) (account-client.cjs says which call is which). Nowhere else.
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
//   account.create {email, password}           -> {ok:true, step:'code'} | error: invalid_email | weak_password | not_allowed | offline | rate_limited | network_limit (Beta 15) | storage | failed
//   account.confirm {code}                     -> {ok:true} | error: wrong_code | expired_code | offline | rate_limited | prepared (Beta 15: a second step or another way in is already on the address) | failed
//   account.resend-code                        -> {ok:true} | error: rate_limited | offline | failed
//   account.sign-in {email, password}          -> {ok:true} | error: wrong | key_missing | offline | rate_limited | storage | unfinished | failed   (unfinished, 15.1: choosing the password was cut short: the mailed code ends it)
//   account.start-fresh {email, password}      -> {ok:true} | error: wrong | offline | storage | failed
//     (sign-in, start-fresh, forgot-finish, provider-start take `forNew`; they and second-step, provider-finish may also answer error 'elsewhere' + `elsewhere`: the profile's id, and with forNew `profileId`: the new profile's id)
//   account.provider-start {provider}          -> {ok:true} | error: storage | offline | failed      (then view.provider says how it goes: {provider, stage, email?, error?, elsewhere?, forNew}; stage 'waiting' (its tab is open) ->
//                                                 'unlock' (type the Acira password the account has) | 'choose' (it has none yet: choose one) | 'empty' (the account holds nothing yet: use another one, provider-cancel, or keep it) | 'ended' (error: cancelled | timeout | no_account | elsewhere | offline | failed))
//   account.provider-finish {password}         -> {ok:true} | {ok:true, step:'second'} | error: wrong | weak_password | rate_limited | offline | storage | timeout | elsewhere | failed
//   account.pass-away-seen                     -> {ok:true}   the person has been told that a pass was put away here without their doing (view.passAway: 'deleted' = its account was deleted; 'ended' = the service ended the session, which a
//                                                 password reset, "end" on another computer or a deletion does; the service does not always say which)
//   account.provider-keep                      -> {ok:true} | error: storage | elsewhere | failed   (stage 'empty' only: signed in with no Acira password and no data key, view.keyless; nothing is written to the account)
//   account.provider-focus                     -> {ok}   (brings the waiting tab to the front)
//   account.provider-cancel                    -> {ok:true}   (the tab closes, the provider's session is ended, nothing is kept; also clears an 'ended' stage)
//   account.forgot-start {email}               -> {ok:true} (always for a well-formed address) | error: invalid_email | offline | rate_limited
//   account.forgot-finish {email, code, password} -> {ok:true, kept} | error: wrong_code | expired_code | weak_password | offline | storage | failed
//     On a profile with no pass, when the account has a synced copy that this reset would replace (no recovery words, no data key here): {ok:false, error:'loses_copy'} and NOTHING is changed. The session the code gave waits (memory only,
//     10 minutes) for the same request with `lose: true`, or for account.forgot-cancel.
//   account.forgot-cancel                      -> {ok:true}   (a reset that waits is dropped and its session ended)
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
const { startProviderSignIn, LIMIT_MS } = require('./account-provider.cjs');
const { accountConfig, openToEveryone, computersEnabled, securityEnabled, offeredProviders } = require('./account-config.cjs');
const os = require('node:os');

const FIELDS = {
  state: [], create: ['email', 'password'], confirm: ['code'], resendCode: [], signIn: ['email', 'password'], startFresh: ['email', 'password'], forgotStart: ['email'], forgotFinish: ['email', 'code', 'password', 'recovery', 'second'],
  changePassword: ['current', 'password'], delete: ['password'], signOut: [],
  agentUseMine: ['password'], agentUseTheirs: [], // Beta 15: the one-account rule (the agent of this profile on ANOTHER account)
  secondStep: ['code'], computers: [], computerEnd: ['id'], security: [], twoStepStart: ['password'], twoStepConfirm: ['code'], twoStepCancel: [], twoStepOff: ['password'],
  recoveryMake: ['password'], recoveryConfirm: ['password', 'answers'], recoveryRemove: ['password'],
  providerStart: ['provider'], providerFinish: ['password'], providerFocus: [], providerCancel: [], providerKeep: [], forgotCancel: [], passAwaySeen: [],
};
/** Routes that can sign in to a profile that does not exist yet (`forNew: true`). */
/** Routes whose plain yes means: this profile is signed in now. */
const SIGNS_IN = new Set(['confirm', 'signIn', 'startFresh', 'secondStep', 'forgotFinish', 'providerFinish', 'providerKeep']);
const NEW_PROFILE = new Set(['signIn', 'startFresh', 'forgotFinish', 'providerStart']);
/** Fields a route may carry without having to: forgot-finish's recovery words and second-step code (only a person who has them sends them). */
// 15.1: an account with no Acira password (its file says `kept`) is asked for none: these three then come without one.
const OPTIONAL = { forgotFinish: ['recovery', 'second'], providerFinish: ['password'], delete: ['password'], agentUseMine: ['password'] };   // (Beta 15: sign-in's agentSwitch is a true/false flag, checked with forNew and lose)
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
  'account.pass-away-seen': 'passAwaySeen', 'account.provider-start': 'providerStart', 'account.provider-finish': 'providerFinish', 'account.provider-focus': 'providerFocus', 'account.provider-cancel': 'providerCancel', 'account.provider-keep': 'providerKeep', 'account.forgot-cancel': 'forgotCancel',
  'account.agent-use-mine': 'agentUseMine', 'account.agent-use-theirs': 'agentUseTheirs',
};
const fail = (message) => { throw new Error(message); };
/** A pending create's keys live this long; a mailed code is good this long (the service's `otp_expiry`, 600 s). */
const PENDING_MS = 10 * 60 * 1000, CODE_MS = 10 * 60 * 1000, MAX_RECOVERIES = 32;
/** How long a proof that the session is alive (a good refresh, a new session or a getUser) is trusted by the sync engine's token call. */
const CHECK_MS = 5 * 60 * 1000;
/** A sign-out waits this long at most to see that the account holds the pass it brought. */
const PASS_MS = 6 * 1000; const PLAN_MS = 5 * 1000; /* PLANS: how long the Plans page waits for the other account's plan (planBeside) */
/** The six digits of a mailed code (spaces ignored), or null. */
const digitsOf = (code) => { const value = String(code ?? '').replace(/\s+/g, ''); return /^[0-9]{6}$/.test(value) ? value : null; };

function createAccountService({
  directory, keys = null, config = accountConfig(), send, sign = () => null, holdsCertificate = () => false, eligible = () => true, sessionFor = () => null, routed = () => true,
  tell = () => {}, now = Date.now, random = crypto.randomBytes, fileSystem = fs, onWarning = () => {}, setTimer = setTimeout, clearTimer = clearTimeout,
  // round 4: the two switches (functions, asked every time), this computer's name and system (for "Your computers")
  openOn = openToEveryone, computersOn = computersEnabled, securityOn = securityEnabled, deviceName = () => { try { return os.hostname(); } catch { return ''; } }, platform = process.platform,
  // 14.10: ONE sign-in with Acira's agent (account-link.cjs): the agent's account of the same profile is signed in and out with this one
  accountLink = require('./account-link.cjs'),
  // AI in this build asks for an account (account-config.cjs aiAsksForAccount): the Account page says so
  aiAccount = false,
  // the providers the sign-in sheet offers; what happens once a profile is signed in (the feedback service's: the read-only identity round, then the name and picture). It never makes a sign-in fail.
  providers = offeredProviders(), afterSignIn = async () => {},
  // WHOSE the profile's Insider identity is (feedback-service.cjs `identity`): the account (user id) that brought it, or null for the profile's own; whether the account is seen to hold it now; and what becomes of it at the sign-out.
  // `signedOut`: the profile holds no account any more (its sync files go).
  identityOwner = () => null, confirmIdentity = async () => false, identityLeaves = () => false, identityStays = () => true, identityAway = () => null, identityAwaySeen = () => {}, signedOut = () => {},
}) {
  /** WHICH sign-in a profile is in: a number that changes whenever an account is written to the profile or goes from it (a renewed token is the same sign-in). Whatever waits for the network, a window or a timer notes it before and compares
   *  it after: an answer that belongs to an earlier sign-in writes nothing, forgets nothing and is handed to nobody. */
  const signIns = new Map(), signInOf = (profileId) => signIns.get(profileId) || 0, nextSignIn = (profileId) => signIns.set(profileId, signInOf(profileId) + 1);
  const files = createAccountStore({ dir: directory, keys, fileSystem });
  const store = {
    ...files,
    write(profileId, fields) { files.write(profileId, fields); nextSignIn(profileId); },
    writeKeyless(profileId, fields) { files.writeKeyless(profileId, fields); nextSignIn(profileId); },
    remove(profileId) { nextSignIn(profileId); return files.remove(profileId); },
  };
  const client = createAccountClient({ config, send, now });
  const live = new Map();     // profile id -> {accessToken, expiresAt}: in memory only
  const leaving = new Set();  // profile ids whose agent is being signed out right now (signOutAgent)
  const lent = new Map();     // profile id -> the access token its agent was lent last (lendToAgent): in memory only
  const unsaved = new Map();  // profile id -> {replaces, token}: the refresh token the service just gave, when the file could not take it yet (`replaces` is the used-up one still on the file): in memory only. It is sent next and saved again at every use.
  const proven = new Map();   // profile id -> when the sign-in service last showed the session alive (a refresh, a new session or getUser): in memory only
  const minePlans = new Map(); // Beta 15: profile id -> {userId, plan (null: none), at} of THIS page's account, asked only while the agent is on another account that has a plan
  const askingPlan = new Set(), PLAN_RETRY_MS = 60_000;
  const problems = new Map(); // profile id -> 'offline' after a call that nothing answered, until one succeeds
  const busy = new Set();
  const queues = new Map();   // profile id -> the end of its running chain of requests
  const pending = new Map();  // profile id -> {email, authKey, wrapKey, codeAt, createdAt, timer, verified}: a create waiting for its code. MEMORY ONLY (see the rules above).
  const recoveries = new Map(); // address -> when its reset code was asked for (memory only, so a code that is too old can be told from a wrong one)
  const enrolling = new Map();  // profile id -> {factorId, createdAt}: a second authenticator waiting for its first code (round 4; memory only)
  const keyPending = new Map(); // profile id -> {bytes, words, ask, createdAt}: a recovery key shown and not yet confirmed (round 4; MEMORY ONLY, never on disk; wiped after 10 minutes, on use, on sign-out and on quit)
  const resetHeld = new Map();  // profile id -> {email, session, createdAt}: a forgotten-password session that is waiting for the second-step code or for the right recovery words (memory only, 10 minutes)
  const attempts = new Map();  // profile id (the window's) -> a provider sign-in: {provider, forNew, stage, run, session, email, person, error, elsewhere, timer}. MEMORY ONLY: its session is never written; it is ended on Cancel, sign-out, timeout, quit and when it is done.
  const notify = (profileId) => { try { tell(profileId); } catch { /* a closed window */ } };

  // ---- 14.10: one sign-in with Acira's agent ---------------------------------------------------------------------------------------------------------------------------------------------------
  /** After this computer signed in (or its session was renewed by a password change or reset): the agent of the same profile gets a session of the SAME account, a second one made here with the derived
   *  key (its own refresh chain: the two sides never spend one refresh token). Best effort: the browser's own sign-in never waits on it or fails by it. Nothing is handed while the agent is off. */
  async function handToAgent(profileId, email, authKey, link, { replace = false } = {}) {
    const agent = accountLink.agent(profileId);
    if (!agent || typeof agent.adoptSession !== 'function' || !authKey || !link) return;
    try {
      const second = await client.signIn(email, authKey, link.session);
      if (!second.ok || !second.session || !second.session.userId) return;
      const s = second.session;
      // Beta 15, ONE ACCOUNT A PROFILE: an agent signed in to ANOTHER account (perhaps with a paid plan there) is never switched without the person's word. Without it (replace) the browser's sign-in goes
      // on alone and the page shows both accounts and lets the person choose (view.agentOther); with it, the agent signs out of the other account first.
      const theirs = agentAccountOf(profileId);
      if (theirs && theirs.userId && theirs.userId !== s.userId) {
        if (!replace) { await endSession(s.accessToken, link); notify(profileId); return; }
        if (typeof agent.signOut === 'function') await agent.signOut();
      }
      await agent.adoptSession({ accessToken: s.accessToken, refreshToken: s.refreshToken, expiresAt: s.expiresAt, userId: s.userId, email });
    } catch (error) { onWarning(`Account: the agent could not take the session (${error?.code || 'error'}).`); }
  }
  /** The same for an account with no Acira password (15.1): there is no second session to make, so the agent is LENT the one this computer holds (account-link.cjs LENT). Best effort, and never over another account's sign-in without the
   *  person's word, like handToAgent. */
  async function lendToAgent(profileId, { userId, email }, { replace = false } = {}) {
    const agent = accountLink.agent(profileId), current = live.get(profileId);
    if (!agent || typeof agent.adoptSession !== 'function' || !current) return;
    try {
      const theirs = agentAccountOf(profileId);
      if (theirs && theirs.userId && theirs.userId !== userId) {
        if (!replace) { notify(profileId); return; }
        if (typeof agent.signOut === 'function') await agent.signOut();
      }
      lent.set(profileId, current.accessToken);
      await agent.adoptSession({ accessToken: current.accessToken, refreshToken: accountLink.LENT, expiresAt: current.expiresAt, userId, email });
    } catch (error) { onWarning(`Account: the agent could not take the session (${error?.code || 'error'}).`); }
  }
  /** What the agent gets when it asks for a new token (account-link.cjs `lend`). It asks when the one it was lent runs out or was refused: so the very token it was given last is renewed first. */
  async function lend(profileId, userId) {
    const holder = () => { try { return store.read(profileId); } catch { return { state: 'none' }; } };
    const answer = () => { const here = holder(), current = live.get(profileId); lent.set(profileId, current.accessToken); return { ok: true, accessToken: current.accessToken, expiresAt: current.expiresAt, userId: here.userId, email: here.email }; };
    const refused = () => { const here = holder(); return leaving.has(profileId) ? 'gone' : here.state === 'busy' ? 'offline' : here.state !== 'ready' || here.keyless || (userId && here.userId !== userId) ? 'gone' : null; };
    const first = refused();
    if (first) return { ok: false, error: first };
    const fresh = () => { const current = live.get(profileId); return Boolean(current) && current.expiresAt - now() > EXPIRY_MARGIN && current.accessToken !== lent.get(profileId); };
    if (fresh()) return answer();
    return inLine(profileId, async () => {
      const late = refused(); // signed out, or somebody else signed in, while this waited in line
      if (late) return { ok: false, error: late };
      if (fresh()) return answer();
      const link = linkOf({ profileId });
      if (!link) return { ok: false, error: 'offline' };
      const got = noted(profileId, await accessToken(profileId, link.session, true));
      return got.ok ? answer() : { ok: false, error: ['expired', 'signed-out'].includes(got.error) ? 'gone' : 'offline' };
    });
  }
  /** This computer signed out: so does the agent of the same profile (one session). */
  async function signOutAgent(profileId, userId = local(profileId).userId, email = local(profileId).email) {
    const agent = accountLink.agent(profileId);
    if (!agent || typeof agent.signOut !== 'function') return;
    const theirs = agentAccountOf(profileId);
    if (theirs && (theirs.userId && userId ? theirs.userId !== userId : String(theirs.email || '').toLowerCase() !== String(email || '').toLowerCase())) return; // Beta 15 (and O-1: by address when no id is kept): the agent is on another account, maybe with a plan: not this sign-out's to end
    leaving.add(profileId); // the agent may ask for a token while it stops what it was doing: it is told 'gone' at once and never waits for the very request that is signing it out
    try { await agent.signOut(); } catch { /* best effort */ } finally { leaving.delete(profileId); }
  }
  /** The agent's account on this profile ({signedIn, email, userId, plan}) while it is signed in, else null. `plan` is the agent's paid plan's name, or null for none. */
  function agentAccountOf(profileId) {
    let a = null;
    try { a = accountLink.agentAccount(profileId); } catch { a = null; }
    return a && a.signedIn === true && (a.userId || a.email) ? { email: typeof a.email === 'string' ? a.email : '', userId: typeof a.userId === 'string' ? a.userId : null, plan: typeof a.plan === 'string' && a.plan ? a.plan : null, planKnown: a.planKnown !== false } : null;
  }
  /** Beta 15: the agent of this profile is on ANOTHER account than `email` / `userId` (by id when both are known, else by address): {email, plan}, else null. */
  /** Beta 15: when the agent's other account has a paid plan, the page must know whether ITS account has one too (the main key goes to the account with the plan; with both, this page's).
   *  {minePlan} once known (null: none), else {minePlanUnknown: true} and it is asked in the background (once a minute at most); the page is told again when the answer comes. */
  function minePlanOf(ctx, userId) {
    const profileId = ctx.profileId;
    const kept = minePlans.get(profileId);
    if (kept && kept.userId === userId && kept.known) return { minePlan: kept.plan };
    if (!askingPlan.has(profileId) && !(kept && kept.userId === userId && now() - kept.at < PLAN_RETRY_MS)) {
      askingPlan.add(profileId);
      Promise.resolve().then(async () => {
        const link = linkOf(ctx);
        const got = link ? await authed(profileId, link.session, (token) => client.planOf(token, link.session)) : { ok: false };
        minePlans.set(profileId, { userId, known: got.ok === true, plan: got.ok === true ? got.plan ?? null : null, at: now() });
        if (got.ok === true) notify(profileId);
      }).catch(() => { minePlans.set(profileId, { userId, known: false, plan: null, at: now() }); }).finally(() => askingPlan.delete(profileId));
    }
    return { minePlanUnknown: true };
  }
  function agentOtherOf(profileId, { email = null, userId = null } = {}) {
    const theirs = agentAccountOf(profileId);
    if (!theirs) return null;
    const other = theirs.userId && userId ? theirs.userId !== userId : (theirs.email || '').toLowerCase() !== String(email || '').toLowerCase();
    return other ? { email: theirs.email, plan: theirs.plan, ...(theirs.plan || theirs.planKnown ? {} : { planUnknown: true }) } : null;   // (O-2) planUnknown: the agent has not heard about a plan yet
  }
  accountLink.setBrowser({
    lend,
    /** Beta 15: the account this profile is signed in to here ({email, userId}) or null; the agent asks before it takes a sign-in of its own. */
    account: (profileId) => { const here = local(profileId); return here.state === 'ready' ? { email: here.email, userId: here.userId || null } : null; },
    /** Beta 15: the agent refused a sign-in to another account here (the panel shows the sentence); this page has nothing to change, it is only told. */
    agentRefused: (profileId) => notify(profileId),
    agentChanged: (profileId) => notify(profileId),
    // The person signed out of the agent: this computer signs out of the same account too (the service is told; nothing on this computer is deleted but the account file).
    agentSignedOut: (profileId, info = {}) => {
      // Beta 15: the agent's person signed out of ANOTHER account than this page's: this page stays signed in.
      const mine = local(profileId);
      if (info && typeof info.userId === 'string' && mine.state === 'ready' && mine.userId && mine.userId !== info.userId) { notify(profileId); return undefined; }
      // Only a profile that holds no account file at all has nothing to sign out. A file the system refuses to read for a moment is still there: the sign-out the person asked for goes on.
      if (local(profileId).state !== 'ready' && !store.exists(profileId)) { notify(profileId); return undefined; }
      return inLine(profileId, async () => {
        const link = linkOf({ profileId }), pass = await passAtSignOut(profileId, link), current = live.get(profileId);
        try { if (current && client.available() && link) await client.signOut(current.accessToken, link.session); } catch { /* best effort */ }
        dropPending(profileId); dropSecurityMemory(profileId); leaveHere(profileId, pass);
      }).finally(() => notify(profileId));
    },
  });
  /** PLANS (24 Dec 2026), never a second plan by mistake (account-link.cjs planBeside): asked by the agent's Plans page when it opens and again at the press that would open Checkout. The service is asked only when the
   *  account here is another one than the agent's (`mine`). It reads and changes nothing, never marks the Account page as offline, and answers within PLAN_MS ("not known" then). Only the token waits in the profile's line. */
  async function planBeside(profileId, mine) {
    const here = local(profileId), low = (text) => String(text || '').trim().toLowerCase();
    if (here.state !== 'ready') return null;
    if (here.userId && mine.userId ? here.userId === mine.userId : low(here.email) === low(mine.email)) return null;
    const unknown = { email: here.email, plan: null, known: false }, signIn = signInOf(profileId), link = linkOf({ profileId });
    if (!link || !client.available()) return unknown;
    const tokenOf = (force) => inLine(profileId, async () => (signInOf(profileId) === signIn ? accessToken(profileId, link.session, force) : { ok: false, error: 'signed-out' }));
    const ask = async () => {
      let got = await tokenOf(false), said = got.ok ? await client.planOf(got.token, link.session) : got;
      if (got.ok && !said.ok && said.error === 'expired') { got = await tokenOf(true); said = got.ok ? await client.planOf(got.token, link.session) : got; }
      if (local(profileId).state !== 'ready') return null; // signed out here while the service answered
      if (signInOf(profileId) !== signIn || !said.ok) return unknown;
      return said.userId && said.userId === mine.userId ? null : { email: here.email, plan: said.plan, known: true };
    };
    let timer = null;
    try { return await Promise.race([ask(), new Promise((resolve) => { timer = setTimer(() => resolve(unknown), PLAN_MS); timer?.unref?.(); })]); } catch { return unknown; } finally { clearTimer(timer); }
  }
  accountLink.setPlanReader?.(planBeside);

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
  /** The profile's account file: {state:'none'} | {state:'ready', email, userId, kdf}. A file that was read and is damaged or not ours is treated as signed out and removed; a read the system refused is not (see `busy`). */
  function local(profileId) {
    let found;
    try { found = store.read(profileId); } catch { return { state: 'none' }; }
    if (found.state === 'unreadable') { store.remove(profileId); return { state: 'none' }; }
    if (found.state === 'busy') return { state: 'none' }; // the system refused the read for a moment: shown and treated as not signed in right now, and NOTHING is removed (the next read finds the file)
    return found;
  }
  /** An ordinary profile that can reach the account service, with or without an Insider pass: enough to sign in to an account that exists (see TWO CHECKS above). */
  const reachable = (ctx) => Boolean(config) && client.available() && Boolean(ctx.profileId) && eligible(ctx);
  /** Does the profile hold a pass that counts for whoever is signed in on it? A pass an account brought counts for that account alone: not for the next person, and not for nobody. */
  const passCounts = (profileId) => {
    if (!holdsCertificate(profileId)) return false;
    const owner = identityOwner(profileId);
    if (!owner) return true;
    const here = local(profileId);
    return here.state === 'ready' && here.userId === owner;
  };
  // Beta 15 (account-config.cjs OPEN_TO_EVERYONE): every ordinary profile may make and use an account; the pass then counts only for what it gives (the identity), never as the key to the account.
  const usable = (ctx) => reachable(ctx) && (openOn() === true || passCounts(ctx.profileId));
  /** The profile is signed in to another account than this one: nothing is ever written over it (the person signs out first). */
  const occupied = (profileId, userId, email) => { const here = local(profileId); return here.state === 'ready' && (here.userId && userId ? here.userId !== userId : here.email !== email); };

  /** The accounts on this computer's other profiles, {profile id: {email, userId}}: the clear part of their files, read and never repaired or removed here. */
  function accountsHere() {
    const found = {};
    for (const id of store.list()) { let read; try { read = store.read(id); } catch { continue; } if (read.state === 'ready') found[id] = { email: read.email, userId: read.userId }; }
    return found;
  }
  /** The other profile that holds this account, or null (`own`: the profile the sign-in is for; null for a profile still to be made). A file from before user ids were kept is told by its address. */
  const elsewhereOf = (userId, email, own) => Object.entries(accountsHere()).find(([id, item]) => id !== own && eligible({ profileId: id }) /* a file whose profile is gone is nobody's home */ && (item.userId ? item.userId === userId : item.email === email))?.[0] ?? null;

  /** What the interface is shown. */
  function view(ctx) {
    const none = { available: false, signedIn: false, email: null, busy: false, problem: null, pending: null };
    if (!config || !ctx || !ctx.profileId || !eligible(ctx)) return none;
    const found = local(ctx.profileId);
    const signedIn = found.state === 'ready';
    // Beta 15 (found on real Linux with no keyring): a computer that cannot keep the account safely says so BEFORE anyone types an address and a password, signed in or not (the page then offers nothing that cannot work).
    const problem = !store.protects() ? 'storage' : signedIn && problems.get(ctx.profileId) === 'offline' ? 'offline' : null;
    // While a create waits for its code, `email` is the address the code was sent to (signedIn stays false), so a reopened code sheet can show it; when the pending create is dropped it is null again.
    const waiting = pendingOf(ctx.profileId);
    const others = Object.fromEntries(Object.entries(accountsHere()).filter(([id]) => id !== ctx.profileId && eligible({ profileId: id })).map(([id, item]) => [id, item.email])), attempt = attempts.get(ctx.profileId);
    const base = { available: usable(ctx), signIn: reachable(ctx), others, providers: reachable(ctx) ? [...providers] : [], signedIn, email: signedIn ? found.email : waiting ? waiting.email : null, busy: busy.has(ctx.profileId), problem, pending: waiting ? (waiting.kind === 'second' ? 'second' : 'code') : null };
    // 14.10: signed in through Acira's agent but not here yet: the page shows that account (its address) and asks only for the password that opens the synced copy on this computer. The field exists only then.
    const viaAgent = !signedIn && !waiting ? accountLink.agentAccount(ctx.profileId) : null;
    if (aiAccount) base.aiAccount = true;
    if (viaAgent && viaAgent.signedIn === true && typeof viaAgent.email === 'string' && viaAgent.email) base.agent = { email: viaAgent.email };
    // Beta 15 (security review H6): a create whose code was taken but whose password was never set (Acira stopped in between): finish it with Forgot password
    const unfinished = !signedIn && !waiting ? store.unfinished(ctx.profileId) : null;
    if (unfinished) base.unfinished = { email: unfinished };
    // Beta 15, one account a profile: signed in here AND the agent on another account (from before this rule, or the agent kept its own when this side signed in). Both are shown; the person chooses.
    const otherHere = signedIn ? agentOtherOf(ctx.profileId, { email: found.email, userId: found.userId || null }) : null;
    if (otherHere) base.agentOther = otherHere.plan ? { ...otherHere, ...minePlanOf(ctx, found.userId || null) } : otherHere;
    if (signedIn && found.userId && identityOwner(ctx.profileId) === found.userId) base.passLeaves = true; // the pass and points here came with this account and go with it at the sign-out
    const away = signedIn ? null : identityAway(ctx.profileId); // a pass was put away here without the person's doing, and nobody has been told yet
    if (away) base.passAway = away;
    if (found.keyless) base.keyless = true; // signed in before 15.1 with no Acira password: no data key here, so no sync until they sign in once more
    if (found.kept) base.passwordless = true; // 15.1: an account that needs no Acira password: nothing on the page asks for one
    if (attempt) base.provider = { provider: attempt.provider, stage: attempt.stage, ...(attempt.email ? { email: attempt.email } : {}), ...(attempt.error ? { error: attempt.error } : {}), ...(attempt.elsewhere ? { elsewhere: attempt.elsewhere } : {}), forNew: attempt.forNew };
    // Round 4: the three extra fields exist ONLY while a switch is on, so a build with both off answers exactly what it always did.
    return computersOn() || securityOn() ? { ...base, computers: computersOn(), security: securityOn() && !found.kept /* all of it is proved with a password */, twoStep: securityOn() && signedIn && found.twoStep === true } : base;
  }
  const reply = (ctx, ok, error, extra = {}) => ({ ok, ...(ok ? extra : { error, ...(extra.agent ? { agent: extra.agent } : {}) }), view: view(ctx) });
  const linkOf = (ctx) => { const session = sessionFor(ctx); return routed(session) ? { session } : null; };

  const forgetLocal = (profileId) => { live.delete(profileId); lent.delete(profileId); proven.delete(profileId); problems.delete(profileId); unsaved.delete(profileId); return store.remove(profileId); }; // false: the file could be neither deleted nor marked, and the profile is still signed in
  /** The SERVICE ended the session (a reset, a sign-out on another computer, or the account is `deleted`): the account goes from this computer, and so does the identity it had brought, set aside until that account signs in here again. The person
   *  did not do that here, so they are told (view.passAway). */
  const sessionGone = (profileId, { deleted = false } = {}) => {
    const found = local(profileId), theirs = found.state === 'ready' && Boolean(found.userId) && identityOwner(profileId) === found.userId;
    if (!forgetLocal(profileId)) return; // still signed in as far as this computer can say: the pass stays with its account, and the next use of the session tries again
    if (theirs) { try { identityLeaves(profileId, { keep: true, why: deleted ? 'deleted' : 'ended' }); } catch (error) { onWarning(`Account: the pass could not be set aside (${error?.code || 'error'}).`); } }
  };
  /** A session this computer holds now: its access token is kept in memory and the session counts as just proven alive. */
  const holdLive = (profileId, accessToken, expiresAt) => { live.set(profileId, { accessToken, expiresAt }); proven.set(profileId, now()); };
  /** Notes whether the last call reached the service: the view's `problem` is 'offline' after one that nothing answered, until one succeeds (and the interface is told when that changes). */
  const noted = (profileId, result) => {
    const before = problems.get(profileId);
    if (result && result.error === 'offline') problems.set(profileId, 'offline'); else if (result && result.ok) problems.delete(profileId);
    if (problems.get(profileId) !== before) notify(profileId);
    return result;
  };

  /** A good access token for the profile: the one in memory while it has more than 60 s left, else a refresh (the new refresh token is saved before anything uses the access token). */
  async function accessToken(profileId, session, force = false) {
    const current = live.get(profileId);
    if (current && !force && current.expiresAt - now() > EXPIRY_MARGIN) return { ok: true, token: current.accessToken };
    const secrets = store.secrets(profileId), signIn = signInOf(profileId);
    if (!secrets) return { ok: false, error: 'storage' };
    try {
      // A renewed token the file could not take is the live one: the one on the file was used up by that renewal. It is held with the token it replaced, so a file that was written since (another sign-in) is never
      // mixed with it. Saved again first, so the file is right as soon as it can be.
      const held = unsaved.get(profileId);
      const mine = held && held.replaces === secrets.refreshToken ? held : null;
      if (held && !mine) unsaved.delete(profileId);
      let onFile = secrets.refreshToken;
      if (mine) { let saved = false; try { saved = store.setRefreshToken(profileId, mine.token); } catch { saved = false; } if (saved) { unsaved.delete(profileId); onFile = mine.token; } }
      const holder = local(profileId).userId, made = await client.refresh(mine ? mine.token : secrets.refreshToken, session);
      // Signed out, or somebody else signed in, while the service answered: this answer is about that earlier sign-in. Nothing of it is kept, and the session it renewed is ended, since nobody holds it any more.
      if (signInOf(profileId) !== signIn || (made.ok && made.session.userId && holder && made.session.userId !== holder)) {
        if (made.ok) void client.signOut(made.session.accessToken, session).catch(() => {});
        return { ok: false, error: 'signed-out' };
      }
      if (!made.ok) {
        // ONLY the service's own "this session is over" answers (client.refresh: `gone`) end it here: the local file goes; the password signs in again (the data key comes back from the service).
        // Anything else (nothing answered, a bare 401, a server fault) is `offline` and wipes nothing.
        if (made.error === 'gone') { sessionGone(profileId, made); return { ok: false, error: 'expired' }; }
        return made;
      }
      // The service has just used up the token it was sent and given a new one: whatever happens to the file now, the new one is not lost (it is held and tried again), and the new access token is good.
      let saved = false; try { saved = store.setRefreshToken(profileId, made.session.refreshToken); } catch { saved = false; }
      if (saved) unsaved.delete(profileId);
      else {
        // The file is gone (the profile was removed, or signed out, while the renewal was on its way): nothing is kept for it, and nothing is handed back.
        if (!store.exists(profileId)) return { ok: false, error: 'storage' };
        if (!unsaved.has(profileId)) onWarning('Account: the renewed sign-in could not be written to the file yet; it is kept and written again.'); // once per streak
        unsaved.set(profileId, { replaces: onFile, token: made.session.refreshToken });
      }
      if (securityOn() && made.session.twoStep !== undefined) store.setTwoStep(profileId, made.session.twoStep);
      holdLive(profileId, made.session.accessToken, made.session.expiresAt);
      return { ok: true, token: made.session.accessToken };
    } finally { secrets.dataKey.fill(0); }
  }
  /** One authorised call; when the service says the access token is no good, one refresh and one more try. */
  async function authed(profileId, session, call) {
    const signIn = signInOf(profileId), seen = (id, result) => (signInOf(id) === signIn ? noted(id, result) : result);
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
  async function liveToken(profileId, session, { force = false, asks = client } = {}) {
    const signIn = signInOf(profileId), got = await accessToken(profileId, session);
    if (!got.ok) return got;
    if (!force && now() - (proven.get(profileId) ?? -Infinity) < CHECK_MS) return got;
    const asked = await asks.getUser(got.token, session);
    if (signInOf(profileId) !== signIn) return { ok: false, error: 'signed-out' }; // the answer is about a sign-in that is over: it neither proves nor ends the one there is now
    if (asked.ok) { proven.set(profileId, now()); if (securityOn() && asked.factors) store.setTwoStep(profileId, asked.factors.some((f) => f.verified)); return got; }
    if (asked.error === 'gone') { sessionGone(profileId, asked); return { ok: false, error: 'signed-out' }; }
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
  const sessionOf = (profileId) => engineSession(profileId, usable);
  /** The same shape for the READ-ONLY identity round alone (sync-service.cjs `pullIdentity`): given to a signed-in profile whether or not it holds a pass, because the pass is what that round brings. Never handed to anything else. */
  const identitySessionOf = (profileId) => engineSession(profileId, reachable);
  function engineSession(profileId, allowed) {
    if (typeof profileId !== 'string' || !profileId) return null;
    const ctx = { profileId, private: false, tor: false };
    if (!allowed(ctx) || !store.protects()) return null;
    const found = local(profileId);
    if (found.state !== 'ready' || !found.userId || !knownVersion(found)) return null;
    const secrets = store.secrets(profileId);
    if (!secrets) return null;
    const dataKey = secrets.dataKey;
    let keyCheck;
    try { keyCheck = account.keyCheck(dataKey); } catch { dataKey.fill(0); return null; }
    const signIn = signInOf(profileId);
    const coded = (code) => Object.assign(new Error(`The account session is not available (${code}).`), { code });
    return {
      url: config.url, key: config.key, userId: found.userId, keyCheck, dataKey,
      accessToken: () => inLine(profileId, async () => {
        const own = () => signInOf(profileId) === signIn && local(profileId).state === 'ready'; // signed out, or signed in anew, since this session was made: it gets nothing of what is there now
        if (!own()) throw coded('signed-out');
        const link = linkOf({ profileId });
        if (!link) throw coded('offline');
        const got = await liveToken(profileId, link.session);
        if (own()) noted(profileId, got);
        if (!got.ok) throw coded(['offline', 'expired', 'storage', 'signed-out'].includes(got.error) ? got.error : 'failed');
        if (!own()) throw coded('signed-out');
        return got.token;
      }),
    };
  }

  /**
   * A sign-out, before anything is forgotten: 'none' (the pass and points here are the profile's own, or there are none), 'held' (this account brought them and is seen to hold them: they can go) or 'unknown' (it brought them, but nothing
   * proves it still has them: offline, a session that is over, a reset that left the account's copy under another key). Asked for a few seconds at most.
   */
  async function passAtSignOut(profileId, link) {
    const found = local(profileId), owner = identityOwner(profileId);
    if (!owner || found.state !== 'ready' || owner !== found.userId) return 'none';
    if (!link || !client.available() || found.keyless || !knownVersion(found)) return 'unknown';
    // When the time is up the questions are cut off. The one thing never cut is a renewal of the session: only its answer can end that session (accessToken), and like every late answer it finds a sign-in that is over and keeps nothing.
    let timer = null, dataKey = null, over = false;
    const cut = new AbortController(), asks = client.withSignal(cut.signal);
    const ask = (async () => {
      const got = await liveToken(profileId, link.session, { force: true, asks });
      if (!got.ok || over) return 'unknown';
      const secrets = store.secrets(profileId);
      if (!secrets) return 'unknown';
      dataKey = secrets.dataKey;
      // the account's lock must still be about THIS key: a package nobody can open any more is no copy
      if (found.kept) { const asked = await asks.keptKey(got.token, link.session); if (!asked.ok || over || asked.state !== 'kept' || !asked.check || !account.checkMatches(dataKey, asked.check)) return 'unknown'; }
      else { const rows = await asks.readKeys(got.token, link.session); if (!rows.ok || over || !rows.rows.some((row) => row.kind === 'password' && account.checkMatches(dataKey, row.key_check))) return 'unknown'; }
      return await confirmIdentity(profileId, { url: config.url, key: config.key, userId: found.userId, keyCheck: account.keyCheck(dataKey), dataKey, signal: cut.signal, accessToken: async () => got.token }) === true ? 'held' : 'unknown';
    })().catch(() => 'unknown').finally(() => { dataKey?.fill(0); });
    try { return await Promise.race([ask, new Promise((resolve) => { timer = setTimer(() => resolve('unknown'), PASS_MS); timer?.unref?.(); })]); } finally { over = true; cut.abort(); clearTimer(timer); }
  }
  /** The profile's account goes from this computer, and the pass it brought with it. {ok, passKept?: that pass had to stay on this computer because it may be the only copy}; ok false: the account file could be neither deleted nor marked, so the
   *  profile is still signed in and nothing else was touched. */
  function leaveHere(profileId, pass, why) {
    if (!forgetLocal(profileId)) return { ok: false };
    const kept = pass === 'unknown'; // it is set aside here, sealed, and comes back with its own account; until then it counts for nobody and is on nobody's profile
    if (pass !== 'none') { try { identityLeaves(profileId, { keep: kept, why }); } catch (error) { onWarning(`Account: the pass could not be taken away (${error?.code || 'error'}).`); } } // still there after a failure: it counts for its own account alone (passCounts)
    try { signedOut(profileId); } catch { /* its files go at the next start */ }
    return { ok: true, ...(kept ? { passKept: true } : {}) };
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

  /** A new profile's name until the account's own arrives: what the provider says, else the part of the address before the @, with a capital. */
  const nameFor = (email, person) => person?.name || [...email.split('@')[0]].slice(0, 40).map((letter, at) => (at ? letter : letter.toLocaleUpperCase())).join('');
  /** Writes the account (`write(profile id)`): on the window's own profile, or on one the window makes now; one that was made for a write that failed is taken away again. {ok, profileId} | {ok:false, error}. */
  async function place(ctx, { forNew, email, person, userId }, write) {
    let profileId = ctx.profileId;
    // looked for once more right before the write: another window may have signed in to the same account while this one was on its way
    const home = elsewhereOf(userId, email, forNew ? null : profileId);
    if (home) return { ok: false, error: 'elsewhere', elsewhere: home };
    if (!forNew && !eligible({ profileId })) return { ok: false, error: 'failed' }; // the profile was removed while the sign-in was on its way: nothing is written for it
    if (!forNew && occupied(profileId, userId, email)) return { ok: false, error: 'other_account' };
    if (!forNew && store.read(profileId).state === 'busy') return { ok: false, error: 'storage' }; // there is a file the system will not show for a moment: whose it is is not known, so it is not written over
    if (forNew) {
      try { profileId = await ctx.makeProfile({ name: nameFor(email, person) }); } catch { profileId = null; }
      if (typeof profileId !== 'string' || !profileId || profileId === ctx.profileId) return { ok: false, error: 'failed' };
    }
    try { write(profileId); return { ok: true, profileId }; } catch (error) {
      if (forNew) { try { store.remove(profileId); await ctx.removeProfile(profileId); } catch { onWarning('Account: a profile made for a sign-in that could not be kept is still there.'); } }
      return { ok: false, error: error?.code === 'storage' ? 'storage' : 'failed' };
    }
  }
  const canMake = (ctx) => typeof ctx.makeProfile === 'function' && typeof ctx.removeProfile === 'function';
  /** The answer to a finished `establish`: its error, with the profile that has the account already; or the new profile's id. */
  const settled = (ctx, done, allowed) => (done.ok ? reply(ctx, true, undefined, { ...(done.profileId !== ctx.profileId ? { profileId: done.profileId } : {}), ...(done.person ? { person: done.person } : {}) }) : { ...reply(ctx, false, ['elsewhere', 'other_account'].includes(done.error) ? done.error : plainError(done, allowed)), ...(done.elsewhere ? { elsewhere: done.elsewhere } : {}) });

  /**
   * Steps shared by sign-in and start-fresh once the service has given a session: read the key rows, open the data key with this password, keep the result on this computer. NEVER makes a data key on
   * its own: no row to open is `key_missing` (and, only in `fresh` mode, which is the person's own yes, a new key replaces the rows through account_fresh). `fresh: 'empty'` (a profile with no pass, and a provider sign-in) makes
   * the first copy of an account that has NO key row, and never replaces one. `derived` belongs to the caller. `forNew`: the profile is made here, at the write. Before anything is read or changed the account's other home on this
   * computer is looked for (`elsewhere`).
   * Resolves {ok} or {ok:false, error}; a session that is not kept is ended again, so nothing is half done.
   */
  async function establish(ctx, email, derived, made, link, { fresh = false, forNew = false, person = null, agentSwitch = false } = {}) {
    const token = made.accessToken;
    if (!made.userId) { await endSession(token, link); return { ok: false, error: 'failed' }; } // an answer that does not say whose session it is
    const home = elsewhereOf(made.userId, email, forNew ? null : ctx.profileId);
    if (home) { await endSession(token, link); return { ok: false, error: 'elsewhere', elsewhere: home }; }
    if (!forNew && occupied(ctx.profileId, made.userId, email)) { await endSession(token, link); return { ok: false, error: 'other_account' }; } // before anything of that account is read or changed
    const rows = await client.readKeys(token, link.session);
    if (!rows.ok) { await endSession(token, link); return rows; }
    if (!versionsKnown(rows.rows)) { await endSession(token, link); return { ok: false, error: 'failed' }; }
    let opened = openRows(rows.rows, derived.wrapKey), dataKey = opened?.dataKey || null, kdf = opened?.row.kdf ?? account.KDF_CURRENT;
    // 15.1: no lock at all, but the service keeps a key for this account (it was used without a password so far, and has one now): THAT key is the one its copy is locked with, so this password locks it now, and the service's own goes.
    // The key comes only right after the provider's sign-in or a mailed code, never to a password's session (a stolen session could make one). An address and its password lead here when choosing it was cut short: `unfinished`, the mailed code ends it.
    if (!dataKey && !rows.rows.length) {
      let held = await client.keptKey(token, link.session);
      if (held.ok && held.state === 'kept' && held.check) held = await client.keptKey(token, link.session, { take: true });
      if (held.ok && held.dataKey) {
        const put = await lockKept(token, derived, held.dataKey, link);
        if (put.ok) dataKey = held.dataKey; else { held.dataKey.fill(0); held = put; }
      }
      if (!held.ok) { await endSession(token, link); if (held.error !== 'old_session') return held; if (!forNew) store.markUnfinished(ctx.profileId, email); return { ok: false, error: 'unfinished' }; }
    }
    if (!dataKey) {
      const mine = rows.rows.some((row) => row.kind === 'password' || row.kind === 'password-next');
      // Rows that this password cannot open are never replaced by a sign-in; no row to open means the person decides (key_missing), and only `fresh` makes a new key.
      if (!fresh || (fresh === 'empty' && rows.rows.length)) { await endSession(token, link); return { ok: false, error: mine ? 'failed' : 'key_missing' }; }
      dataKey = account.newDataKey(random); kdf = account.KDF_CURRENT; opened = null;
      const lock = account.wrapDataKey(derived.wrapKey, dataKey, random), check = account.keyCheck(dataKey);
      // 'empty' goes through account_key_put, which REFUSES when a `password` row exists: a copy made on another computer a moment ago, or one this session was not shown, is never replaced.
      const made2 = fresh === 'empty' ? await client.keyPut(token, derived.authKey, 'password', lock, check, link.session) : await client.fresh(token, derived.authKey, lock, check, link.session);
      if (!made2.ok) { dataKey.fill(0); await endSession(token, link); return made2; }
    }
    try {
      const kept = await place(ctx, { forNew, email, person, userId: made.userId }, (id) => store.write(id, { email, userId: made.userId, kdf, refreshToken: made.refreshToken, dataKey, twoStep: securityOn() && made.twoStep === true }));
      if (!kept.ok) { await endSession(token, link); return kept; }
      const profileId = kept.profileId;
      holdLive(profileId, made.accessToken, made.expiresAt);
      problems.delete(profileId);
      await nameThisComputer(token, made, link, dataKey);
      await handToAgent(profileId, email, derived.authKey, link, { replace: agentSwitch === true });
      // An earlier password change that got as far as the new password but not its promotion: this password (the new one) opened the `password-next` row, so the change is finished now (best effort:
      // the next sign-in tries again, and any computer that knows the new password reads the data key from `password-next` meanwhile).
      if (opened && opened.row.kind === 'password-next') { try { await client.keyPromote(token, derived.authKey, link.session); } catch { /* the next sign-in tries again */ } }
      return { ok: true, profileId, person };
    } finally { dataKey.fill(0); }
  }

  /** The key the service keeps is locked with the person's password from now on, and the service's copy goes (account_kept_lock). */
  const lockKept = (token, derived, dataKey, link) => client.keptLock(token, derived.authKey, account.ownProof(dataKey), account.wrapDataKey(derived.wrapKey, dataKey, random), link.session);

  /**
   * 15.1, an account that needs no Acira password: the service gives the key it keeps for the person (or makes it now), right after the provider's sign-in. `entry` is the attempt; its session goes on as this profile's own, and the agent
   * is lent it. {ok, profileId, person} | {ok:false, error}: `has_password`: a password was chosen on another computer a moment ago (the attempt stays and asks for it); after `offline` and `rate_limited` it stays too, to be tried again; `timeout`: its session is over or
   * too old for the key, so the attempt is over as well and the person starts it anew.
   */
  async function establishKept(ctx, entry, link) {
    const profileId = ctx.profileId, { email, forNew, person } = entry;
    const got = await client.keptKey(entry.session.accessToken, link.session, { take: true });
    try {
      if (attempts.get(profileId) !== entry) return { ok: false, error: 'failed' }; // cancelled meanwhile: its session was ended there
      if (got.ok && got.state !== 'kept') { entry.stage = got.state === 'own' ? 'unlock' : 'choose'; return { ok: false, error: got.state === 'own' ? 'has_password' : 'failed' }; }
      if (!got.ok && ['old_session', 'expired'].includes(got.error)) { endAttempt(profileId, entry, 'timeout', { email }); return { ok: false, error: 'timeout' }; }
      if (!got.ok) return got;
      if (!account.checkMatches(got.dataKey, got.check)) return { ok: false, error: 'failed' };
      const made = entry.session;
      entry.session = null; dropAttempt(profileId); // the session goes on as this profile's own
      const kept = await place(ctx, { forNew, email, person, userId: made.userId }, (id) => store.write(id, { email, userId: made.userId, kdf: account.KDF_CURRENT, refreshToken: made.refreshToken, dataKey: got.dataKey, kept: true, twoStep: securityOn() && made.twoStep === true }));
      if (!kept.ok) { await endSession(made.accessToken, link); return kept; }
      holdLive(kept.profileId, made.accessToken, made.expiresAt);
      problems.delete(kept.profileId);
      await nameThisComputer(made.accessToken, made, link, got.dataKey);
      await lendToAgent(kept.profileId, { userId: made.userId, email });
      return { ok: true, profileId: kept.profileId, person };
    } finally { got.dataKey?.fill(0); }
  }
  const KEPT_ERRORS = ['has_password', 'offline', 'rate_limited', 'storage', 'timeout'];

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
  /** The data key this profile itself holds for the account (`here`: its account file; the caller wipes it), or null. Whether it is still THE account's key is the caller's to ask. */
  const ownKeyOf = (profileId, here, email) => (here.state === 'ready' && here.email === email && !here.keyless && knownVersion(here) ? store.secrets(profileId)?.dataKey ?? null : null);
  const holdReset = (profileId, email, session) => { resetHeld.set(profileId, { email, session, createdAt: now() }); };
  /** A reset that waits is given up: the session its mailed code gave is ended on the service. */
  const dropReset = (profileId, link) => { const held = resetHeld.get(profileId); resetHeld.delete(profileId); if (held && link) void endSession(held.session.accessToken, link); };

  const handlers = {
    state: (ctx) => ({ view: view(ctx) }),

    async create(ctx, { email, password }) {
      if (!usable(ctx)) return reply(ctx, false, 'failed');
      const mail = account.normalizeEmail(email);
      if (!account.validEmail(mail)) return reply(ctx, false, 'invalid_email');
      if (account.passwordProblem(password, mail)) return reply(ctx, false, 'weak_password');
      if (!store.protects()) return reply(ctx, false, 'storage');
      if (occupied(ctx.profileId, null, mail)) return reply(ctx, false, 'other_account');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null, kept = false;
        try {
          derived = await account.deriveKeys(password, mail);
          // The account is made UNCONFIRMED by the signed function (Beta 15 v2: with or without a pass), which has the service mail a 6-digit code. Its answer is the same for a new address, one that
          // is waiting for its code and one that already has an account.
          // Beta 15 (security review PA-1 / H2): the create carries NO real password. The request keeps its password field (the 14.12 function wants it) with 43 random characters nobody keeps; the account's
          // password is set at the confirm, with the session the mailed code gives (the code proves the mailbox). So the sign-up function never sees the derived key at all.
          const throwaway = crypto.randomBytes(32).toString('base64url');
          const created = await client.createAccount(mail, throwaway, (url, body) => sign(ctx.profileId, { method: 'POST', url, body }), link.session);
          if (!created.ok) return reply(ctx, false, plainError(created, ['not_allowed', 'clock', 'offline', 'rate_limited', 'network_limit', 'busy_hour', 'mail_busy']));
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
            store.markUnfinished(profileId, entry.email); // (H6) if Acira stops between the code and the password, the next start leads to Forgot password
            const verified = await client.verify('signup', entry.email, digits, link.session);
            if (!verified.ok) { if (verified.error !== 'offline') store.clearUnfinished(profileId); return reply(ctx, false, codeError(verified, entry.codeAt, ['offline', 'rate_limited'])); }
            entry.verified = verified.session; // the code is used up: a retry after a later failure goes on from here
          }
          const made = entry.verified, token = made.accessToken;
          if (!made.userId || !eligible({ profileId }) || occupied(profileId, made.userId, entry.email)) { await endSession(token, link); dropPending(profileId); return reply(ctx, false, 'failed'); } // somebody signed in here, or the profile went, while the code was on its way
          // Beta 15 (security review PA-1): the code proves the mailbox, so its owner decides the password. Before anything is written, the account takes THIS create's password with the session the code just
          // gave. A stranger who sent a create for the same address while this one waited (sign-up is open) changes nothing: whatever password the account was waiting under, it is this one now.
          // Security review H1-H5: the confirm guard (migration 20261224000200) has already emptied any password a stranger put on the waiting account, in the same write that confirmed it. Before the person's
          // own goes on: anything a stranger could have prepared (a second step, another way in) stops the confirm with a clear word, rather than go on into an account that is not only theirs.
          if (!entry.passwordSet) {
            const seen = await client.getUser(token, link.session);
            if (!seen.ok) return reply(ctx, false, seen.error === 'offline' ? 'offline' : 'failed');
            if ((seen.factors || []).length || (seen.providers || []).some((name) => name !== 'email')) { await endSession(token, link); dropPending(profileId); store.clearUnfinished(profileId); return reply(ctx, false, 'prepared'); }
            const set = await client.changePassword(token, entry.authKey, link.session);
            if (!set.ok) return reply(ctx, false, plainError(set, ['offline', 'rate_limited'])); // the pending keys and the session stay: pressing Confirm again goes on from here
            entry.passwordSet = true;
            // every other session of the account ends, by its own call (H5; with the guard none can exist: a second line)
            let others = await client.signOutOthers(token, link.session);
            if (!others.ok) others = await client.signOutOthers(token, link.session);
            store.clearUnfinished(profileId); // the password is the person's now: an ordinary sign-in finishes from here
          }
          dataKey = account.newDataKey(random);
          let put = await client.keyPut(token, entry.authKey, 'password', account.wrapDataKey(entry.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session);
          if (!put.ok && put.error === 'refused') {
            // A `password` row is already there: an earlier try wrote it but its answer was lost. The same password opens it, so that data key is the account's.
            const rows = await client.readKeys(token, link.session), opened = rows.ok && versionsKnown(rows.rows) ? openRows(rows.rows, entry.wrapKey) : null;
            if (opened) { dataKey.fill(0); dataKey = opened.dataKey; put = { ok: true }; }
          }
          if (!put.ok && put.error === 'wrong') { await endSession(token, link); dropPending(profileId); return reply(ctx, false, 'failed'); } // the address was already waiting under another password: Forgot password sets this one
          if (!put.ok) return reply(ctx, false, plainError(put, ['offline', 'rate_limited'])); // the pending keys and the session stay: pressing Confirm again goes on from here
          if (!eligible({ profileId }) || occupied(profileId, made.userId, entry.email)) { await endSession(token, link); dropPending(profileId); return reply(ctx, false, 'failed'); }
          try { store.write(profileId, { email: entry.email, userId: made.userId, kdf: account.KDF_CURRENT, refreshToken: made.refreshToken, dataKey }); } catch (error) {
            await endSession(token, link); dropPending(profileId);
            onWarning(`Account: create could not be kept (${error?.code || 'error'}).`);
            return reply(ctx, false, 'failed'); // the account exists with its key: signing in works
          }
          holdLive(profileId, made.accessToken, made.expiresAt);
          problems.delete(profileId);
          await nameThisComputer(token, made, link, dataKey);
          await handToAgent(profileId, entry.email, entry.authKey, link);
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

    async signIn(ctx, { email, password, forNew, agentSwitch }) {
      // Beta 15, one account a profile: the agent of this profile is on another account. The question comes first, naming that account and its plan; only the person's second press (agentSwitch) goes on,
      // and then the agent signs out of the other account and takes this one. Nothing is sent before.
      const other = !forNew && reachable(ctx) ? agentOtherOf(ctx.profileId, { email: account.normalizeEmail(email) }) : null;
      if (other && agentSwitch !== true) return reply(ctx, false, 'agent_other', { agent: other });
      return signInOrFresh(ctx, email, password, { fresh: false, forNew, agentSwitch: Boolean(other) });
    },
    async startFresh(ctx, { email, password, forNew }) { return signInOrFresh(ctx, email, password, { fresh: usable(ctx) ? true : 'empty', forNew }); },

    // ---- signing in with a provider (account-provider.cjs) -----------------------------------------------------------------------------------------------------------------------------------------
    async providerStart(ctx, { provider, forNew = false }) {
      if (!reachable(ctx) || !providers.includes(provider) || typeof ctx.openTab !== 'function' || (forNew && !canMake(ctx))) return reply(ctx, false, 'failed');
      if (!store.protects()) return reply(ctx, false, 'storage');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      const profileId = ctx.profileId;
      dropAttempt(profileId); dropPending(profileId);
      const entry = { provider, forNew: forNew === true, stage: 'waiting', run: null, session: null, link };
      attempts.set(profileId, entry);
      try {
        entry.run = await startProviderSignIn({ provider, client, session: link.session, openTab: ctx.openTab, random, setTimer, clearTimer, end: (result) => providerBack(profileId, entry, result).catch(() => endAttempt(profileId, entry, 'failed')) });
        if (attempts.get(profileId) !== entry) { entry.run.cancel(); return reply(ctx, false, 'failed'); }
      } catch (error) { if (attempts.get(profileId) === entry) attempts.delete(profileId); onWarning(`Account: a provider sign-in could not start (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); }
      notify(profileId);
      return reply(ctx, true);
    },
    async providerFocus(ctx) { const entry = attempts.get(ctx.profileId); return entry?.run && await entry.run.focus() ? reply(ctx, true) : reply(ctx, false, 'failed'); },
    /** "Keep this one": the account that holds nothing yet is signed in as it is, with no password (15.1: establishKept). Only against a service that keeps no keys is it as before: no data key, no key row, nothing written to the account and
     *  nothing to sync; with the agent on the session is then the agent's (one session is never used by two). */
    async providerKeep(ctx) {
      if (!reachable(ctx)) return reply(ctx, false, 'failed');
      const profileId = ctx.profileId, entry = attempts.get(profileId);
      if (!entry || entry.stage !== 'empty' || (entry.forNew && !canMake(ctx))) return reply(ctx, false, entry?.error === 'timeout' ? 'timeout' : 'failed');
      if (!store.protects()) return reply(ctx, false, 'storage');
      return exclusive(ctx, async () => {
        const { session, email, forNew, person } = entry;
        if (attempts.get(profileId) !== entry || !session) return reply(ctx, false, 'failed');
        const here = forNew ? { state: 'none' } : local(profileId);
        if (here.state === 'ready' && !here.keyless && here.userId === session.userId) { dropAttempt(profileId); return reply(ctx, true); } // this very account was opened here with its password meanwhile: its key stays
        if (entry.kept) { const link = linkOf(ctx); return link ? settled(ctx, await establishKept(ctx, entry, link), KEPT_ERRORS) : reply(ctx, false, 'offline'); } // 15.1: signed in, and it syncs like any other
        const placed = await place(ctx, { forNew, email, person, userId: session.userId }, (id) => store.writeKeyless(id, { email, userId: session.userId, kdf: account.KDF_CURRENT }));
        if (!placed.ok) return { ...reply(ctx, false, placed.error), ...(placed.elsewhere ? { elsewhere: placed.elsewhere } : {}) };
        const target = placed.profileId, agent = accountLink.agent(target), takes = Boolean(agent) && typeof agent.adoptSession === 'function';
        live.delete(target); problems.delete(target);
        if (takes) {
          entry.session = null; // handed over: Cancel does not end it any more
          try { await agent.adoptSession({ accessToken: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt, userId: session.userId, email }); } catch (error) {
            // Nobody holds the session, and the agent would not be signed in as the person was told: undone as a whole, and said.
            onWarning(`Account: the agent could not take the session (${error?.code || 'error'}).`);
            store.remove(target); await endSession(session.accessToken, entry.link);
            if (forNew) { try { await ctx.removeProfile(target); } catch { onWarning('Account: a profile made for a sign-in that could not be kept is still there.'); } }
            dropAttempt(profileId);
            return reply(ctx, false, 'failed');
          }
        }
        dropAttempt(profileId); // with no agent nothing here needs a session (no data key, no sync): it is ended on the service, and no token of it is written anywhere
        return reply(ctx, true, undefined, { ...(placed.profileId !== profileId ? { profileId: placed.profileId } : {}), person });
      });
    },
    async providerCancel(ctx) { if (ctx.profileId) { dropAttempt(ctx.profileId); dropPending(ctx.profileId); } return reply(ctx, true); },
    /**
     * The Acira password after a provider. 'unlock': the password the account has. It is proved to the SERVICE first, with an ordinary password sign-in: the service counts and slows wrong tries, and the locked data key is fetched
     * only once the password is right, so this computer never holds something to guess against. 'choose': the account has no password and no key row; the typed one becomes its password and locks its first data key.
     * 'ready' (15.1): the account needs no password at all; the interface sends this by itself, with none.
     */
    async providerFinish(ctx, { password }) {
      if (!reachable(ctx)) return reply(ctx, false, 'failed');
      const profileId = ctx.profileId, entry = attempts.get(profileId);
      if (!entry || !['unlock', 'choose', 'ready'].includes(entry.stage)) return reply(ctx, false, entry?.error === 'timeout' ? 'timeout' : 'failed');
      if (entry.forNew && !canMake(ctx)) return reply(ctx, false, 'failed');
      if (entry.stage === 'ready') { // 15.1: nothing is asked; whatever password came along is not looked at
        const link = linkOf(ctx);
        if (!store.protects() || !link) return reply(ctx, false, link ? 'storage' : 'offline');
        // the sheet sends it by itself, so two windows of the profile may both do: one run, one answer
        entry.finishing ||= exclusive(ctx, async () => {
          try {
            if (!entry.forNew) await sessionEnded(profileId, link.session);
            if (attempts.get(profileId) !== entry || !entry.session) return reply(ctx, false, 'failed'); // cancelled
            return settled(ctx, await establishKept(ctx, entry, link), KEPT_ERRORS);
          } catch (error) { onWarning(`Account: a provider sign-in stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); }
        }).finally(() => { entry.finishing = null; });
        return entry.finishing;
      }
      if (entry.stage === 'choose' ? account.passwordProblem(password, entry.email) : !password) return reply(ctx, false, entry.stage === 'choose' ? 'weak_password' : 'wrong');
      if (!store.protects()) return reply(ctx, false, 'storage');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null, kept = false;
        const { email, forNew, person } = entry;
        try {
          if (!forNew) await sessionEnded(profileId, link.session);
          derived = await account.deriveKeys(password, email);
          if (attempts.get(profileId) !== entry) return reply(ctx, false, 'failed'); // cancelled meanwhile
          let session = entry.session;
          if (entry.stage === 'unlock') {
            const signed = await client.signIn(email, derived.authKey, link.session);
            if (!signed.ok) return reply(ctx, false, plainError(signed, ['wrong', 'rate_limited', 'offline']));
            if (attempts.get(profileId) !== entry || signed.session.userId !== entry.session.userId) { await endSession(signed.session.accessToken, link); return reply(ctx, false, 'failed'); }
            session = signed.session;
            dropAttempt(profileId); // the provider's own session has done its work: it is ended
            if (securityOn() && session.twoStep === true && session.aal !== 'aal2') {
              holdPending(profileId, { kind: 'second', email, authKey: derived.authKey, wrapKey: derived.wrapKey, session, fresh: 'empty', forNew, person });
              kept = true;
              return reply(ctx, true, undefined, { step: 'second' });
            }
          } else {
            // The step was decided up to ten minutes ago. A password and a first copy made meanwhile on another computer are never replaced: asked once more, right before the change.
            const again = await client.keyDates(session.accessToken, link.session);
            if (attempts.get(profileId) !== entry) return reply(ctx, false, 'failed');
            if (!again.ok) return reply(ctx, false, plainError(again, ['offline']));
            if (Object.keys(again.dates).length) { entry.stage = 'unlock'; return reply(ctx, false, 'has_password'); }
            const changed = await client.changePassword(session.accessToken, derived.authKey, link.session);
            if (!changed.ok) return reply(ctx, false, plainError(changed, ['weak_password', 'rate_limited', 'offline']));
            if (attempts.get(profileId) !== entry) return reply(ctx, false, 'failed');
            entry.session = null; dropAttempt(profileId); // the session goes on as this profile's own
          }
          return settled(ctx, await establish(ctx, email, derived, session, link, { fresh: 'empty', forNew, person }), ['wrong', 'offline', 'rate_limited', 'storage']);
        } catch (error) { onWarning(`Account: a provider sign-in stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { if (!kept) derived?.wrapKey.fill(0); }
      });
    },

    /** The interface has shown why a pass was put away here (view.passAway). */
    passAwaySeen(ctx) { if (ctx && ctx.profileId && eligible(ctx)) identityAwaySeen(ctx.profileId); return reply(ctx || {}, true); },

    /** Beta 15, one account a profile, while the page shows both (view.agentOther): "Use <this account> for both". The password proves it here and makes the agent's session of THIS account; the agent signs
     *  out of the other one first (the person read its plan's name on the page). */
    async agentUseMine(ctx, { password }) {
      if (!reachable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !agentOtherOf(ctx.profileId, { email: found.email, userId: found.userId || null })) return reply(ctx, false, 'failed');
      const link = linkOf(ctx);
      if (found.kept) { // 15.1: no password to type: the press is the word
        if (!link) return reply(ctx, false, 'offline');
        return exclusive(ctx, async () => {
          const got = noted(ctx.profileId, await accessToken(ctx.profileId, link.session));
          if (!got.ok) return reply(ctx, false, plainError(got, ['offline']));
          await lendToAgent(ctx.profileId, found, { replace: true });
          return reply(ctx, true);
        });
      }
      if (typeof password !== 'string' || !password) return reply(ctx, false, 'wrong');
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null;
        try {
          derived = await account.deriveKeys(password, found.email);
          const proved = await client.signIn(found.email, derived.authKey, link.session);
          if (!proved.ok) return reply(ctx, false, plainError(proved, ['wrong', 'rate_limited', 'offline']));
          if (proved.session.userId !== found.userId) { await endSession(proved.session.accessToken, link); return reply(ctx, false, 'failed'); }
          await endSession(proved.session.accessToken, link); // the proof's own session; the agent gets one of its own below
          await handToAgent(ctx.profileId, found.email, derived.authKey, link, { replace: true });
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: the agent could not take this account (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); }
      });
    },
    /** Beta 15: "Use <the agent's account> for both": this page signs out of its account (as Sign out does: the synced copy stays in the account) and the agent keeps its own, plan and all. The page then
     *  shows the agent's account and asks only for its password to sync here (view.agent). */
    async agentUseTheirs(ctx) {
      if (!reachable(ctx)) return reply(ctx, false, 'failed');
      const found = local(ctx.profileId);
      if (found.state !== 'ready' || !agentOtherOf(ctx.profileId, { email: found.email, userId: found.userId || null })) return reply(ctx, false, 'failed');
      return handlers.signOut(ctx); // signOutAgent leaves an agent on another account alone
    },

    async signOut(ctx) {
      if (!ctx || !ctx.profileId || !eligible(ctx)) return reply(ctx || {}, true);
      return exclusive(ctx, async () => {
        // The service is told when it can be (best effort, never waited on for long); this computer forgets at once either way, and so does a create that was waiting for its code.
        const link = linkOf(ctx), pass = await passAtSignOut(ctx.profileId, link), current = live.get(ctx.profileId), mine = local(ctx.profileId).userId || null, mineEmail = local(ctx.profileId).email || null;
        if (link && current && client.available()) { try { await client.signOut(current.accessToken, link.session); } catch { /* best effort */ } }
        dropPending(ctx.profileId); dropSecurityMemory(ctx.profileId); dropAttempt(ctx.profileId);
        const { ok, ...said } = leaveHere(ctx.profileId, pass);
        await signOutAgent(ctx.profileId, mine, mineEmail); // one session: the agent of this profile signs out too (Beta 15: when it is on this same account)
        return reply(ctx, ok, ok ? undefined : 'storage', said);
      });
    },

    async forgotStart(ctx, { email }) {
      if (!reachable(ctx)) return reply(ctx, false, 'failed');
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

    async forgotFinish(ctx, { email, code, password, recovery, second, forNew = false, lose = false }) {
      if (!reachable(ctx) || (forNew && !canMake(ctx))) return reply(ctx, false, 'failed');
      const mail = account.normalizeEmail(email);
      if (!account.validEmail(mail)) return reply(ctx, false, 'failed');
      if (account.passwordProblem(password, mail)) return reply(ctx, false, 'weak_password');
      // Round 4: a session the mailed code already gave, waiting for the second-step code or for the right recovery words, is used again (the mailed code is used up).
      const held = heldOf(ctx.profileId, mail);
      const digits = digitsOf(code);
      if (!digits && !held) return reply(ctx, false, 'wrong_code');
      if (!store.protects()) return reply(ctx, false, 'storage');
      const here = forNew ? { state: 'none' } : local(ctx.profileId);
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
          // the account is on another profile of this computer: said before the password or anything else of it is changed
          const home = elsewhereOf(session.userId, mail, forNew ? null : profileId);
          if (home) { resetHeld.delete(profileId); await endSession(token, link); return { ...reply(ctx, false, 'elsewhere'), elsewhere: home }; }
          if (!session.userId || (!forNew && occupied(profileId, session.userId, mail))) { resetHeld.delete(profileId); await endSession(token, link); return reply(ctx, false, session.userId ? 'other_account' : 'failed'); }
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
          // 0c. a reset with no recovery words, on a computer that does not hold this account's data key, starts the synced copy anew: every lock goes, and nobody opens the old packages again. The account's pass may be only there. So when the
          // account has any lock or an identity package, what is lost is said first and nothing is changed until they answer (`lose`).
          // This computer's own key counts only while it is the account's: after a reset or a fresh start on another computer it is an old one, and writing it back would shut everybody out of the newer copy.
          if (!recoveredKey) dataKey = ownKeyOf(profileId, here, mail);
          let kinds = null, keeps = false;
          if (dataKey) {
            const rows = await client.readKeys(token, link.session);
            if (!rows.ok) { holdReset(profileId, mail, session); return reply(ctx, false, plainError(rows, ['offline'])); }
            kinds = { ok: true, dates: Object.fromEntries(rows.rows.map((row) => [row.kind, ''])) };
            if (rows.rows.length && !rows.rows.some((row) => account.checkMatches(dataKey, row.key_check))) { dataKey.fill(0); dataKey = null; }
          }
          // 15.1: an account with no lock of its own, whose key the service keeps: that key is the one its copy is locked with, on this computer or not. The password being chosen locks it from now on.
          if (!recoveredKey) {
            kinds ||= await client.keyDates(token, link.session);
            if (!kinds.ok) { holdReset(profileId, mail, session); return reply(ctx, false, plainError(kinds, ['offline'])); }
            if (!Object.keys(kinds.dates).length) {
              let held = await client.keptKey(token, link.session);
              if (held.ok && held.state === 'kept' && held.check) held = await client.keptKey(token, link.session, { take: true });
              // the session the code gave is over, or too old for the key: holding it would answer the same for ever, so a new code is asked for
              if (!held.ok && ['old_session', 'expired'].includes(held.error)) { resetHeld.delete(profileId); await endSession(token, link); return reply(ctx, false, 'expired_code'); }
              if (!held.ok) { holdReset(profileId, mail, session); return reply(ctx, false, plainError(held, ['offline'])); }
              if (held.dataKey) { dataKey?.fill(0); dataKey = held.dataKey; keeps = true; }
            }
          }
          if (!recoveredKey && !lose && !dataKey) {
            const identity = !Object.keys(kinds.dates).length ? await client.holdsIdentity(token, link.session) : { ok: true, held: false };
            if (!identity.ok) { holdReset(profileId, mail, session); return reply(ctx, false, plainError(identity, ['offline'])); }
            if (Object.keys(kinds.dates).length || identity.held) { holdReset(profileId, mail, session); return reply(ctx, false, 'loses_copy'); }
          }
          resetHeld.delete(profileId);
          // 1. the new sign-in value, with the session the code gave
          const changed = await client.changePassword(token, derived.authKey, link.session);
          if (!changed.ok) { await endSession(token, link); return reply(ctx, false, plainError(changed, ['offline', 'weak_password'])); }
          // 2. the data key: the recovery key's copy when the person typed the recovery key, else this computer's own copy when it holds one for this address (kept), else a new one. Either way the service gets ONE
          // `password` row under the new password (and, after a recovery key was used, its `recovery` row again: the fresh copy replaces every row).
          let kept = false;
          if (recoveredKey) { dataKey = recoveredKey; kept = true; } else if (dataKey) kept = true; else dataKey = account.newDataKey(random);
          const fresh = keeps ? await lockKept(token, derived, dataKey, link) : await client.fresh(token, derived.authKey, account.wrapDataKey(derived.wrapKey, dataKey, random), account.keyCheck(dataKey), link.session);
          if (!fresh.ok) { await endSession(token, link); return reply(ctx, false, plainError(fresh, ['offline'])); } // the password is changed; the person starts the reset again (or signs in) to finish
          if (recoveryBytes) {
            const recoverKey = account.recoveryKey(recoveryBytes);
            try { await client.keyPut(token, derived.authKey, 'recovery', account.wrapDataKey(recoverKey, dataKey, random), account.keyCheck(dataKey), link.session); } catch { /* the recovery key stays usable once re-made */ } finally { recoverKey.fill(0); }
          }
          // 3. keep the session here, then end every other session of the account
          const placed = await place(ctx, { forNew, email: mail, userId: session.userId }, (id) => store.write(id, { email: mail, userId: session.userId, kdf: account.KDF_CURRENT, refreshToken: session.refreshToken, dataKey, twoStep: securityOn() && session.twoStep === true }));
          const target = placed.profileId;
          let others = await client.signOutOthers(token, link.session);
          if (!others.ok) others = await client.signOutOthers(token, link.session); // once more; the password and the lock are already new either way
          if (!placed.ok) { await endSession(token, link); live.delete(profileId); return placed.elsewhere ? { ...reply(ctx, false, 'elsewhere'), elsewhere: placed.elsewhere } : reply(ctx, false, 'storage'); }
          holdLive(target, session.accessToken, session.expiresAt);
          problems.delete(target);
          await nameThisComputer(token, session, link, dataKey);
          await handToAgent(target, mail, derived.authKey, link); // every other session ended with the reset, the agent's on this computer too: it gets a new one
          return reply(ctx, true, undefined, { kept, ...(target !== profileId ? { profileId: target } : {}) });
        } catch (error) { onWarning(`Account: reset stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); dataKey?.fill(0); recoveredKey?.fill(0); recoveryBytes?.fill(0); }
      });
    },

    async forgotCancel(ctx) { if (ctx.profileId) dropReset(ctx.profileId, linkOf(ctx)); return reply(ctx, true); },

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
          if (othersEnded) await handToAgent(profileId, found.email, after.authKey, link); // the agent's session on this computer ended with the others: it gets one of the new password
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
      const typed = typeof password === 'string' && password !== '';
      if (!typed && !found.kept) return reply(ctx, false, 'wrong');
      const link = linkOf(ctx);
      if (!link) return reply(ctx, false, 'offline');
      return exclusive(ctx, async () => {
        let derived = null, deleteToken = null;
        try {
          if (await sessionEnded(ctx.profileId, link.session)) return reply(ctx, false, 'failed'); // the session is over: this computer is signed out, nothing is sent
          if (!typed) {
            // 15.1: an account with no password: the person's yes in the sheet is the word. One that got a password on another computer since is asked for it.
            const asked = await authed(ctx.profileId, link.session, (token) => client.keptKey(token, link.session));
            if (!asked.ok) return reply(ctx, false, plainError(asked, ['offline']));
            if (asked.state === 'own') { store.setKept(ctx.profileId, false); return reply(ctx, false, 'has_password'); }
            const got = await accessToken(ctx.profileId, link.session);
            if (!got.ok) return reply(ctx, false, plainError(got, ['offline']));
            deleteToken = got.token;
          } else {
            derived = await account.deriveKeys(password, found.email, found.kdf);
            // The typed password is proved to the service with a sign-in; the account is then deleted by the function that checks it again on the server.
            const proved = await client.signIn(found.email, derived.authKey, link.session);
            if (!proved.ok) return reply(ctx, false, plainError(proved, ['wrong', 'offline']));
            // A person with a second step: the proof session is only at aal1, and the server's functions want aal2: the live session (given its code at sign-in) makes the call.
            deleteToken = proved.session.accessToken;
            if (securityOn() && proved.session.twoStep === true) {
              const got = await accessToken(ctx.profileId, link.session);
              if (!got.ok) return reply(ctx, false, plainError(got, ['offline']));
              deleteToken = got.token;
            }
          }
          // 14.10: the WHOLE Acira account goes through the account's own `delete-account` function: it cancels a paid plan of Acira's agent (Stripe) first and then deletes the person; the key rows and
          // sync packages go with it (they reference the person). Our `account_delete` key function no longer deletes the person (a plan would keep billing).
          const deleted = await client.deleteEverything(deleteToken, link.session);
          if (!deleted.ok) return reply(ctx, false, plainError(deleted, ['wrong', 'offline']));
          await signOutAgent(ctx.profileId, found.userId || null, found.email || null);
          dropPending(ctx.profileId); dropSecurityMemory(ctx.profileId);
          // The account and its copy are gone for good, by its owner's own hand: what it brought is this profile's now. When that cannot be written it is put away like any other, and the person is told.
          const stays = identityOwner(ctx.profileId) !== found.userId || identityStays(ctx.profileId) !== false;
          leaveHere(ctx.profileId, stays ? 'none' : 'unknown', 'deleted');
          return reply(ctx, true);
        } catch (error) { onWarning(`Account: delete stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { derived?.wrapKey.fill(0); }
      });
    },

    // ---- round 4: the second step at sign-in ----------------------------------------------------------------------------------------------------------------------------------------------
    async secondStep(ctx, { code }) {
      if (!reachable(ctx) || !securityOn()) return reply(ctx, false, 'failed');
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
          const { fresh = false, forNew = false, person = null, agentSwitch = false } = entry;
          const done = await establish(ctx, entry.email, { authKey: entry.authKey, wrapKey: entry.wrapKey }, upgraded.session, link, { fresh, forNew, person, agentSwitch });
          dropPending(profileId); // the session was either kept or ended again by establish: either way the wait is over
          return settled(ctx, done, fresh ? ['wrong', 'offline', 'storage'] : ['wrong', 'key_missing', 'offline', 'rate_limited', 'storage']);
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
          const mine = Boolean(current) && current === id.toLowerCase(), pass = mine ? await passAtSignOut(profileId, link) : 'none'; // asked while the session still answers
          const ended = await authed(profileId, link.session, (token) => client.endSessionById(token, id, link.session));
          if (!ended.ok) return reply(ctx, false, plainError(ended, ['offline']));
          // The current session was ended: this computer is signed out (its own copies stay), exactly as after Sign out.
          if (mine) { dropPending(profileId); dropSecurityMemory(profileId); const { ok, ...said } = leaveHere(profileId, pass); return reply(ctx, ok, ok ? undefined : 'storage', { ended: 'this', ...said }); }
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

  /** An attempt goes with everything of it: the tab and the listener, its clock, and the provider's session, which is ended on the service. */
  function dropAttempt(profileId, { quitting = false } = {}) {
    const entry = attempts.get(profileId);
    if (!entry) return;
    attempts.delete(profileId);
    try { clearTimer(entry.timer); } catch { /* none */ }
    entry.run?.cancel();
    if (entry.session) { const token = entry.session.accessToken; entry.session = null; if (!quitting) void endSession(token, entry.link); } // at quit nothing new is sent: the session was never written anywhere and dies unused
  }
  /** The attempt is over without an account: the view says why until the next try or Cancel. */
  function endAttempt(profileId, entry, error, extra = {}) {
    if (attempts.get(profileId) !== entry) return;
    dropAttempt(profileId);
    attempts.set(profileId, { provider: entry.provider, forNew: entry.forNew, stage: 'ended', error, run: null, session: null, ...extra });
    notify(profileId);
  }
  /** The provider has answered. Of the account only its id, its address, the person's name and WHICH KINDS of key rows it has are read: never a locked key (see providerFinish). */
  async function providerBack(profileId, entry, result) {
    const stale = () => attempts.get(profileId) !== entry, drop = (token) => endSession(token, entry.link);
    if (!result.ok) { endAttempt(profileId, entry, result.error); return; }
    const { session, person } = result;
    if (stale()) { await drop(session.accessToken); return; }
    entry.session = session;
    if (!session.userId || !account.validEmail(person.email)) { endAttempt(profileId, entry, 'failed'); return; }
    const home = elsewhereOf(session.userId, person.email, entry.forNew ? null : profileId);
    if (home) { endAttempt(profileId, entry, 'elsewhere', { elsewhere: home, email: person.email }); return; }
    if (!entry.forNew && occupied(profileId, session.userId, person.email)) { endAttempt(profileId, entry, 'other_account', { email: person.email }); return; }
    const kinds = await client.keyDates(session.accessToken, entry.link.session);
    if (stale()) return; // dropAttempt ended the session
    if (!kinds.ok) { endAttempt(profileId, entry, kinds.error === 'offline' ? 'offline' : 'failed'); return; }
    let stage = Object.keys(kinds.dates).length || person.password || session.twoStep === true ? 'unlock' : 'choose'; // (a session at the first of two steps is shown no rows: it is taken for an account that has them)
    // 15.1: no lock and no password: the service keeps the key, and nothing is asked for ('ready'). A service that keeps none ('none') is told apart from one that could not say: then nothing is claimed, and nobody is asked for a password.
    let known = false;
    if (!Object.keys(kinds.dates).length && session.twoStep !== true) {
      const asked = await client.keptKey(session.accessToken, entry.link.session), here = entry.forNew ? { state: 'none' } : local(profileId);
      if (stale()) return;
      if (!asked.ok) { endAttempt(profileId, entry, asked.error === 'offline' ? 'offline' : 'failed'); return; }
      if (asked.state === 'kept') { stage = 'ready'; entry.kept = true; }
      known = Boolean(asked.check) || (here.state === 'ready' && here.userId === session.userId); // it has a copy, or it is the account this profile is signed in to already: no "nothing saved here yet", which led nowhere
    }
    // No key row: does the account hold anything at all? An address picked by mistake gives an account made a moment ago, and a person must not land in it without a word. A profile that holds a pass has something of its own to put there.
    if (!known && !Object.keys(kinds.dates).length && session.twoStep !== true && (entry.forNew || !passCounts(profileId))) {
      const identity = await client.holdsIdentity(session.accessToken, entry.link.session);
      if (stale()) return;
      if (!identity.ok) { endAttempt(profileId, entry, identity.error); return; } // not known: nothing is claimed about it
      if (!identity.held) stage = 'empty';
    }
    Object.assign(entry, { email: person.email, person, stage });
    entry.timer = setTimer(() => endAttempt(profileId, entry, 'timeout'), LIMIT_MS);
    entry.timer?.unref?.();
    notify(profileId);
  }

  /** Sign-in, and "start a fresh synced copy" (`fresh`: the same, plus a new data key through account_fresh when there is none this password opens; 'empty': only when the account has no key row). */
  async function signInOrFresh(ctx, email, password, { fresh, forNew = false, agentSwitch = false }) {
    if (!reachable(ctx) || (forNew && !canMake(ctx))) return reply(ctx, false, 'failed');
    const mail = account.normalizeEmail(email);
    if (!account.validEmail(mail)) return reply(ctx, false, 'wrong');
    if (typeof password !== 'string' || !password) return reply(ctx, false, 'wrong');
    if (!store.protects()) return reply(ctx, false, 'storage');
    const link = linkOf(ctx);
    if (!link) return reply(ctx, false, 'offline');
    const allowed = fresh ? ['wrong', 'offline', 'storage', 'unfinished'] : ['wrong', 'key_missing', 'offline', 'rate_limited', 'storage', 'unfinished'];
    return exclusive(ctx, async () => {
      let derived = null, kept = false;
      try {
        // An account kept here whose session the service has ended (another computer's reset) is forgotten before a sign-in or a fresh start touches the key rows.
        if (!forNew) await sessionEnded(ctx.profileId, link.session);
        derived = await account.deriveKeys(password, mail);
        const signed = await client.signIn(mail, derived.authKey, link.session);
        if (!signed.ok) return reply(ctx, false, plainError(signed, fresh ? ['wrong', 'offline'] : ['wrong', 'rate_limited', 'offline']));
        // Round 4: a person who has a second step is asked for its code right after the password. The first session (at aal1) and the derived keys wait in MEMORY ONLY (10 minutes) until account.second-step
        // gives the session at aal2; nothing is read from the key table before that (it would answer nothing) and nothing is written to disk.
        if (securityOn() && signed.session.twoStep === true && signed.session.aal !== 'aal2') {
          holdPending(ctx.profileId, { kind: 'second', email: mail, authKey: derived.authKey, wrapKey: derived.wrapKey, session: signed.session, fresh, forNew, agentSwitch });
          kept = true;
          return reply(ctx, true, undefined, { step: 'second' });
        }
        const done = await establish(ctx, mail, derived, signed.session, link, { fresh, forNew, agentSwitch });
        return settled(ctx, done, allowed);
      } catch (error) { onWarning(`Account: ${fresh ? 'fresh start' : 'sign-in'} stopped (${error?.code || 'error'}).`); return reply(ctx, false, 'failed'); } finally { if (!kept) derived?.wrapKey.fill(0); }
    });
  }

  return {
    /** The interface's entry point: `request` {type:'account.*', ...}, `ctx` {profileId, private, tor, windowId, session}. Unknown types and extra fields are refused. Answers {ok?, error?, view}. */
    async handle(request, ctx) {
      if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.type !== 'string' || !Object.hasOwn(ROUTES, request.type)) fail('Unknown account request.');
      const route = ROUTES[request.type];
      for (const key of Object.keys(request)) if (key !== 'type' && key !== 'profileId' && !FIELDS[route].includes(key) && !(key === 'forNew' && NEW_PROFILE.has(route)) && !(key === 'lose' && route === 'forgotFinish') && !(key === 'agentSwitch' && route === 'signIn')) fail('Unexpected account request field.');
      for (const key of ['forNew', 'lose', 'agentSwitch']) if (request[key] !== undefined && typeof request[key] !== 'boolean') fail(`${key} must be true or false.`);
      if (typeof request.profileId !== 'string' || !request.profileId || request.profileId.length > 200) fail('profileId must be text.');
      // The service acts on the id the page was opened for. A context for another profile (the window moved on between two steps) is refused: nothing is read, written or sent.
      if (!ctx || request.profileId !== ctx.profileId) return route === 'state' ? { view: { ...NOTHING } } : { ok: false, error: 'failed', view: { ...NOTHING } };
      const optional = OPTIONAL[route] || [];
      for (const key of FIELDS[route]) {
        if (optional.includes(key) && request[key] === undefined) continue;
        if (typeof request[key] !== 'string' || request[key].length > (key === 'email' ? 320 : key === 'code' || key === 'second' ? 40 : key === 'id' ? 80 : 1100)) fail(`${key} must be text.`);
      }
      const answer = await handlers[route](ctx || {}, request);
      if (!SIGNS_IN.has(route) || answer.ok !== true || answer.step) return answer;
      try { store.clearUnfinished(answer.profileId || ctx.profileId); } catch { /* looked at again on the next start */ }
      // Signed in. What the account brings by itself (its pass, card and points; a name for a new profile) is fetched now, after the profile's own line of requests is free again, and the answer waits for it a moment.
      const target = answer.profileId || ctx.profileId, signIn = signInOf(target);
      try { await afterSignIn(target, { person: answer.person || null, still: () => signInOf(target) === signIn && local(target).state === 'ready' }, ctx); } catch (error) { onWarning(`Account: what follows a sign-in stopped (${error?.code || 'error'}).`); }
      const { person: _person, ...rest } = answer;
      return { ...rest, view: view(ctx) };
    },
    view, dataKeyOf, sessionFor: sessionOf, identitySessionFor: identitySessionOf,
    /** Does the profile hold the pass that opens all of the account (sync included)? */
    entitled: (profileId) => usable({ profileId, private: false, tor: false }) && local(profileId).keyless !== true,
    /** Signed in with no Acira password chosen (nothing to read, nothing to sync). */
    keyless: (profileId) => local(profileId).keyless === true,
    /** Whether the profile holds an account (for the sync feature). */
    signedIn: (profileId) => local(profileId).state === 'ready',
    /** Which sign-in the profile is in (a number; see signInOf at the top): the sync engine compares it before a late answer writes anything. */
    signInOf,
    /** Who holds the profile: {state: 'ready', userId} | {state: 'none'} | {state: 'busy'} (the system refused the read: nothing is known, and nothing may be concluded). Nothing is repaired or removed here. */
    holderOf: (profileId) => { try { const found = store.read(profileId); return { state: found.state === 'unreadable' ? 'none' : found.state, userId: found.state === 'ready' ? found.userId : null }; } catch { return { state: 'none', userId: null }; } },
    /** The id of the account the profile holds, or null. */
    userIdOf: (profileId) => { const found = local(profileId); return found.state === 'ready' ? found.userId : null; },
    /** Round 4, for the sync engine's passwords gate: true only while SECURITY is on, the profile is signed in and the account has a verified second step. A cached answer (sign-in, refresh and getUser carry it): no request is made. */
    twoStepOn: (profileId) => { try { if (!securityOn() || typeof profileId !== 'string') return false; const found = local(profileId); return found.state === 'ready' && found.twoStep === true && !found.kept /* 15.1: saved passwords go only under a lock that nobody but the person can open */; } catch { return false; } },
    /** A profile that was removed: its account file goes with it, and so does a create waiting for its code (nothing is sent: the account itself stays). */
    // A removed profile leaves nothing of its account behind: the note of an account still waiting for its password (.unfinished.json, it holds the address) goes first, on its own, whatever the rest finds
    forget(profileId) { try { store.clearUnfinished(profileId); } catch { /* the store keeps its own quiet */ } try { dropPending(profileId); dropSecurityMemory(profileId); dropAttempt(profileId); forgetLocal(profileId); } catch (error) { onWarning(`Account: ${error.message}`); } },
    /** The app is quitting: every pending create's keys are wiped and dropped (they were never anywhere else). */
    stop() { for (const profileId of [...attempts.keys()]) dropAttempt(profileId, { quitting: true }); for (const profileId of [...pending.keys()]) dropPending(profileId); for (const profileId of [...keyPending.keys(), ...enrolling.keys(), ...resetHeld.keys()]) dropSecurityMemory(profileId); recoveries.clear(); },
    list: () => store.list(),
  };
}

module.exports = { createAccountService, accountGuard, ROUTES, PENDING_MS };
