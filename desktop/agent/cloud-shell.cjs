'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The Acira Cloud account extras and the in-app feedback, answered by the shell (channels.cjs SHELL list; wired in agent-main.cjs):
//   account.info {}                          -> { configured, authProviders, signInPending, captcha, legal:{terms,privacy,refund,support,supportEmail,source}, offer:{freeCreditsUsd,trialDays,...}|null, reporting:{crashReports,canReport} }
//   account.verifyCode {email, code, consent?} -> {ok:true}        finishes sign-in with the 6-digit code from the e-mail (the alternative to the link)
//   account.restore {}                       -> account state       "Restore purchase / Refresh plan": asks Stripe (through Acira Cloud) what this person paid for
//   account.acceptTerms {}                   -> account state       records acceptance of the Terms and Privacy Policy (server clock + version)
//   account.delete {confirm:true}            -> {ok:true}           cancels the Stripe subscription, deletes the cloud data and sign-in, wipes the local sign-in (needs a click in the panel)
//   account.export {}                        -> {fileName, mediaType, content}   the person's cloud-side data as JSON; the panel saves it through files.saveAs
//   feedback.send {message, contact?, includeDiagnostics?} -> {ok:true, diagnostics}   to the founder's own Acira Cloud project (needs a click in the panel)
//   feedback.settings {} | {crashReports: boolean} -> {crashReports, canReport}        opt-in anonymous crash / error reports, OFF by default
// Every handler answers; failures are "CODE: plain words" errors (the panel splits them back apart). Only the Acira panel may call them.
const { createReporter } = require('./cloud-reporter.cjs');

function ipcError(e) {
  const code = e && typeof e.code === 'string' && /^[a-z_]+$/.test(e.code) ? e.code.toUpperCase() : 'ACCOUNT_ERROR';
  const message = e && typeof e.message === 'string' && e.message ? e.message : 'Something went wrong. Try again in a moment.';
  return new Error(`${code}: ${message}`);
}

/**
 * @param {{
 *   cloudAuth: any,                         // createCloudAuth(...) of cloud-auth.cjs
 *   userDataDir: string, appInfo?: object, diagnostics?: object,
 *   panelFor: (sender: any) => unknown,     // the panel behind a sender, or falsy (not the Acira panel)
 *   requireClick?: (sender: any) => Promise<void>,
 *   planBeside?: (profileId: string, mine: {userId: string | null, email: string | null}) => Promise<object | null>, // tests; else account-link.cjs
 *   fsApi?: object, fetchImpl?: Function, now?: () => number, proc?: object, log?: Function,
 * }} deps
 */
function createCloudShell(deps) {
  const { cloudAuth, panelFor } = deps;
  const requireClick = deps.requireClick || (async () => {});
  const planBeside = deps.planBeside || ((id, mine) => require('../account/account-link.cjs').planBeside(id, mine)); // the same instance the account service registers with (agent-shared.cjs)
  // ACCT3: the account behind a panel is its BROWSER PROFILE's (cloudAuth.profile(id)); the reporter (anonymous feedback / opt-in crash reports) only reads the configuration and never carries a session
  const anonymous = cloudAuth && typeof cloudAuth.hasCloud === 'function' && cloudAuth.hasCloud() ? cloudAuth.cloudFor.anonymous() : null;
  const cloud = anonymous;
  const profileOf = (panelObj) => { try { const id = panelObj && typeof panelObj.profileId === 'function' ? panelObj.profileId() : undefined; return typeof id === 'string' && id ? id : undefined; } catch { return undefined; } };
  const unitOf = (panelObj) => { const id = profileOf(panelObj); if (!id) throw Object.assign(new Error('Open the agent from a browser window.'), { code: 'no_profile' }); return cloudAuth.profile(id); };
  const reporter = createReporter({
    cloud, userDataDir: deps.userDataDir, appInfo: deps.appInfo, diagnostics: deps.diagnostics,
    ...(deps.fsApi ? { fsApi: deps.fsApi } : {}), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.proc ? { proc: deps.proc } : {}), ...(deps.log ? { log: deps.log } : {}),
  });

  const panel = (sender) => { if (!panelFor(sender)) throw new Error('Unknown panel'); };
  const guard = (fn, { click = false } = {}) => async (payload, sender) => {
    panel(sender);
    try {
      if (click) await requireClick(sender);
      return await fn(payload && typeof payload === 'object' ? payload : {}, panelFor(sender));
    } catch (e) {
      throw ipcError(e);
    }
  };
  const needCloud = (panelObj) => {
    if (!cloud || !cloudAuth.configured) throw Object.assign(new Error('Acira Cloud is not set up in this build. Everything else works with your own API key or a local model.'), { code: 'offline_mode' });
    const own = unitOf(panelObj).cloud;
    if (!own) throw Object.assign(new Error('Acira Cloud is not set up in this build.'), { code: 'offline_mode' });
    return own;
  };

  /** Links the panel may show: the release config (validated by public-config.cjs) first, then what the cloud client read from the environment. */
  function legal() {
    const about = typeof cloudAuth.aboutLinks === 'function' ? cloudAuth.aboutLinks() || {} : {};
    const links = cloud && typeof cloud.legalLinks === 'function' ? cloud.legalLinks() : {};
    return {
      terms: about.terms || links.termsUrl || null, privacy: about.privacy || links.privacyUrl || null, refund: about.refund || links.refundUrl || null,
      support: about.support || links.supportUrl || null, supportEmail: about.supportEmail || links.supportEmail || null, source: about.source || null,
    };
  }

  const handlers = {
    'account.info': guard(async (_p, panelObj) => {
      const s = cloudAuth.state(profileOf(panelObj));
      let viewProfile; try { viewProfile = panelObj && typeof panelObj.profileId === 'function' ? panelObj.profileId() : undefined; } catch { viewProfile = undefined; }
      let offer = null;
      let plans = null; // LINK1: the public plan numbers when already read (the read runs in the background and never holds this answer back)
      try { const own = profileOf(panelObj) ? cloudAuth.profile(profileOf(panelObj)).cloud : cloud; offer = own && typeof own.offer === 'function' ? await own.offer() : null; plans = own && typeof own.publicPlans === 'function' ? own.publicPlans() : null; } catch { offer = null; }
      return { configured: Boolean(cloudAuth.configured), authProviders: s.authProviders || [], signInPending: Boolean(s.signInPending), signInEnd: s.signInEnd || null, signInTab: Boolean(s.signInTab), signInHint: s.signInHint === 'press_continue' ? 'press_continue' : null, insiderCertificate: (() => { try { return typeof cloudAuth.insiderHeld === 'function' && cloudAuth.insiderHeld(viewProfile) === true; } catch { return false; } })(), captcha: s.captcha === true, legal: legal(), offer, plans, reporting: reporter.settings() };
    }),
    // ACCT-ID PHASE 4: the answer to the first-link question ('link' binds this account to the device's insider status; 'later' binds nothing)
    // ACCT-ID3 H1: only a REAL press may answer "Link to this account" (it binds the device's insider status); "not now" binds nothing and needs no press
    'account.insiderLink': ((run) => { const withClick = guard(run, { click: true }), plain = guard(run); return (payload, sender) => ((payload && payload.action === 'link') ? withClick : plain)(payload, sender); })(async (p, panelObj) => cloudAuth.insiderLink(profileOf(panelObj), p && (p.action === 'link' || p.action === 'later') ? p.action : 'later')),
    'account.focusSignInTab': guard(async (_p, panelObj) => ({ ok: await cloudAuth.focusSignInTab(profileOf(panelObj)) })),
    'account.focusCheckout': guard(async (_p, panelObj) => ({ ok: await cloudAuth.focusCheckout(profileOf(panelObj)) })),
    // PLANS (24 Dec 2026): who a plan bought on this profile is for, and what this profile's other account pays. `mine` = the agent's account, the one account.upgrade charges (the same unit); `other` = the
    // Account page's account when it is ANOTHER one ({email, plan, known}, account-link.cjs planBeside), else null. The Plans page asks when it opens and again at the press, before Checkout opens.
    'account.buyer': guard(async (_p, panelObj) => {
      const id = profileOf(panelObj), a = ((cloudAuth.panelState || cloudAuth.state)(id) || {}).account || {};
      if (!id || a.signedIn !== true) return { mine: null, other: null };
      const mine = { id: typeof a.userId === 'string' ? a.userId : null, email: a.email || a.emailMasked || null };
      return { mine, other: await planBeside(id, { userId: mine.id, email: mine.email }) };
    }),
    'account.cancelCheckout': guard(async (_p, panelObj) => { cloudAuth.cancelCheckout(profileOf(panelObj)); return { ok: true }; }),
    'account.verifyCode': guard(async (p, panelObj) => {
      // INS5: `type` says what the mailed code is for (signup confirmation or recovery); a recovery also carries the NEW password, derived here (the browser's derivation) and dropped.
      const type = p.type === 'signup' || p.type === 'recovery' ? p.type : undefined;
      const email = String(p.email || '').slice(0, 320);
      const authKey = type === 'recovery' ? await cloudAuth.authKeyOf(email, p.password, { checkRule: true }) : undefined;
      await needCloud(panelObj).verifyCode(email, String(p.code || '').slice(0, 32), { consent: p.consent === true, ...(type ? { type } : {}), ...(authKey ? { authKey } : {}) });
      return { ok: true };
    }),
    'account.restore': guard(async (_p, panelObj) => {
      await needCloud(panelObj).restorePurchase();
      return (cloudAuth.panelState || cloudAuth.state)(profileOf(panelObj)); // PAY7: the same e-mail line as account.state gives this panel
    }),
    'account.acceptTerms': guard(async (_p, panelObj) => {
      await needCloud(panelObj).acceptTerms();
      return (cloudAuth.panelState || cloudAuth.state)(profileOf(panelObj));
    }),
    'account.delete': guard(async (p, panelObj) => {
      if (p.confirm !== true) throw Object.assign(new Error('Confirm that you want to delete your account.'), { code: 'confirmation_required' });
      const own = needCloud(panelObj);
      await unitOf(panelObj).person(() => own.deleteAccount()); // the person's own action: the browser's sign-in goes with it (a loss of the agent's session by itself would leave it)
      return { ok: true };
    }, { click: true }),
    'account.export': guard(async (_p, panelObj) => {
      const out = await needCloud(panelObj).exportData();
      return { fileName: out.fileName, mediaType: out.mediaType, content: out.content };
    }),
    'feedback.send': guard((p) => reporter.sendFeedback(p), { click: true }),
    'feedback.settings': guard(async (p) => (typeof p.crashReports === 'boolean' ? reporter.setCrashReports(p.crashReports) : reporter.settings())),
  };
  return { handlers, reporter, legal };
}

module.exports = { createCloudShell };
