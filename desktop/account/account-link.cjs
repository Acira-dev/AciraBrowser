'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// ONE sign-in for the browser's Account page and Acira's agent (14.10). Both already reach the SAME Acira Cloud account: the agent's e-mail + password sign-in derives its key with the browser's own
// account-crypto.cjs, so one address and password is one person in both. What was two was the SESSION: each side signed in by itself. This file is the meeting point, one instance per app (the agent's
// bundle gets this very module through desktop/agent-shared.cjs), keyed by browser profile:
//   - the browser's account service registers `browser` once; the agent's account of a profile registers `agent(profileId)` while the agent is on;
//   - the browser hands the agent a session of the same account when it signs in (a session of its own, made with the derived key at sign-in, so the two never spend one refresh token);
//   - either side tells the other when it signs out, and the agent tells the browser when it signs in (so the Account page shows the person signed in, whatever way they came in).
//   - LENT (15.1): an account with no Acira password has ONE session, the one its provider sign-in gave: nothing can make a second. The browser keeps it (it alone renews it and ends it) and lends the agent the access token of the
//     moment; where a refresh token would be, the agent holds the word LENT. When it asks the service for a new token with that word, cloud-auth.cjs asks the browser here instead (`lend`).
// Nothing here holds a token, a key or an address: it only routes calls between two objects that live in the same main process. With the agent off nothing registers and every call is a no-op.

let planReader = null; // PLANS (24 Dec 2026): {owner, read}: the browser's account service answers what the account signed in HERE pays (see planBeside)
let browser = null, factory = null; // factory: the agent's own way to make a profile's account unit while the agent is on (it registers itself)
const agents = new Map(); // profile id -> {adoptSession(session), signOut(), account(): {signedIn, email, userId, plan} | null}
const refusals = new Map(); // profile id -> {email, at}: the agent refused a sign-in to another account (Beta 15)

const LENT = 'acira-lent-by-the-browser';
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

module.exports = {
  LENT,
  /** LENT: the token the browser's account holds now, for the agent of the same profile and the same account. {ok:true, accessToken, expiresAt, userId, email}; {ok:false, error:'gone'} when that account is not signed in here any more (the
   *  agent signs out); {ok:false, error:'offline'} for everything that says nothing about the account, a browser side that has not started yet among it (the agent keeps its sign-in and asks again). */
  async lend(profileId, userId) {
    if (!browser || typeof browser.lend !== 'function') return { ok: false, error: 'offline' };
    try { return await browser.lend(profileId, userId); } catch { return { ok: false, error: 'offline' }; }
  },
  /** The browser's account service: {agentChanged(profileId), agentSignedOut(profileId)}. Returns the undo. */
  setBrowser(api) { browser = api || null; return () => { if (browser === api) browser = null; }; },
  /** One profile's agent account (while the agent is on). Returns the undo. */
  setAgent(profileId, api) {
    if (typeof profileId !== 'string' || !profileId || !api) return () => {};
    agents.set(profileId, api);
    return () => { if (agents.get(profileId) === api) agents.delete(profileId); };
  },
  /** While the agent is on: makes a profile's account unit on demand (so a sign-in here reaches a profile whose agent panel was never opened). Returns the undo. */
  setAgentFactory(make) { factory = typeof make === 'function' ? make : null; return () => { if (factory === make) factory = null; }; },
  /** PLANS: the browser's account service says how its own account's plan is asked for. It answers only while that service is the one registered. */
  setPlanReader(read) { planReader = typeof read === 'function' ? { owner: browser, read } : null; },
  /**
   * PLANS, never a second plan by mistake: a plan is always bought for the AGENT's account (the Plans page shows that one and Checkout charges it). Until people have settled on one account, the Account page of the
   * same profile can hold ANOTHER one, and that one may pay already. `mine` = the agent's account {userId, email}. Resolves null (nobody signed in here, or the same account) or
   * {email, plan: 'plus' | 'pro' | 'team' | null, known}: `known` false = the service could not be asked, so the page says that instead of "no plan".
   */
  async planBeside(profileId, mine) { return planReader && browser && planReader.owner === browser ? planReader.read(profileId, mine || {}) : null; },
  /** The agent's account of a profile, or null (agent off). Made on demand while the agent is on. */
  agent(profileId) {
    if (!agents.has(profileId) && factory && typeof profileId === 'string' && profileId) safe(() => factory(profileId));
    return agents.get(profileId) || null;
  },
  /** Beta 15, ONE ACCOUNT A PROFILE: the account the browser's Account page holds on this profile, {email, userId}, or null. The agent asks it before it keeps a sign-in of its own. */
  browserAccount(profileId) { return browser && typeof browser.account === 'function' ? safe(() => browser.account(profileId), null) : null; },
  /** Beta 15: called by the agent when it refused (and ended) a sign-in to another account than the browser's on this profile. `info.email` = the browser's account (the sentence names it). */
  agentRefused(profileId, info = {}) { refusals.set(profileId, { email: typeof info.email === 'string' ? info.email : '', at: Date.now() }); if (browser && typeof browser.agentRefused === 'function') safe(() => browser.agentRefused(profileId)); },
  /** The last refusal for a profile (the agent's sign-in sheet shows ONE sentence of ours, REFUSAL_TEXT_ID, with that address), or null; `take` clears it once shown. */
  agentRefusal(profileId, { take = false } = {}) { const r = refusals.get(profileId) || null; if (take) refusals.delete(profileId); return r; },
  /** What the agent knows of its account for a profile: {signedIn, email, userId, plan} or null (plan: the paid plan's name, or null). */
  agentAccount(profileId) { const a = agents.get(profileId); return a && typeof a.account === 'function' ? safe(() => a.account(), null) : null; },
  /** Called by the agent: its account of `profileId` signed in or changed. */
  agentChanged(profileId) { if (browser && typeof browser.agentChanged === 'function') safe(() => browser.agentChanged(profileId)); },
  /** Called by the agent: the person signed out of the agent for `profileId`: the browser signs out too (one session). */
  agentSignedOut(profileId, info = {}) { if (browser && typeof browser.agentSignedOut === 'function') return safe(() => browser.agentSignedOut(profileId, info)); return undefined; },
  /** Tests only. */
  reset() { browser = null; factory = null; agents.clear(); refusals.clear(); },
  /** The id of the sentence the agent's sign-in shows when it refuses (src/i18n `account.agentRefused`, 13 languages): it names the account this profile uses and says to sign in with it, or to sign out in Settings first. */
  REFUSAL_TEXT_ID: 'account.agentRefused',
};
