// SPDX-License-Identifier: AGPL-3.0-only
/* Magic links: the trusted service that finds the SIGN-IN LINK the SITE e-mailed the person. Called only by vault-fill.cjs (never by a tool, the model or a page). The twin of
 * mail-code.cjs: the same reader (webmail in the person's own signed-in session), the same page / sender / freshness / kind / once-only rules, and one more that is the link's own:
 * WHERE IT GOES. The matcher (agent-core vault/mail-link/match.ts) decides; this file only reads, polls and follows tracking redirects through the injected resolver.
 *
 *   fetch({runId, tabId, profileId, pageUrl, askedAtMs, context, signal})
 *     -> {ok:true, finalUrl, secrets, masked, senderHost, site, confirm}   the one address to open; the caller registers `secrets` with the scrubber BEFORE it opens `finalUrl`
 *     -> {ok:false, reason, message, toolCode}                              a FIXED sentence; never mail text, never an address
 *
 * `finalUrl` is a bearer token: whoever has it is signed in. It leaves this function only toward the vault's own navigation; what anything else may see of it is `masked`
 * (origin and path, query and fragment hidden). Nothing of a mail or a link is logged: the log line names the site and the sender's domain.
 * The switch (setting `mailLinks`, default OFF, separate from the code switch) is read here again, so a flip stops it at once. */
'use strict';

const WAIT_MS = 60 * 1000;
const POLL_MS = 5 * 1000;
const RETRY_REASONS = new Set(['no_mail', 'stale', 'no_link']);

const READER_FAILURES = {
  not_signed_in: 'Your mail is not open in this browser, so Acira could not look for the link. You can open it yourself.',
  unavailable: 'Acira could not read your mail just now. You can open the link yourself.',
  unsupported: 'Acira cannot read this kind of mail here. You can open the link yourself.',
};

function sleep(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(); }
    if (signal) signal.addEventListener('abort', done, {once: true});
  });
}

/**
 * @param {{
 *   core: {mailCode: object, mailLink: object},
 *   settings: {get(key: string, fallback?: unknown): unknown},
 *   pickReader: (profileId: string) => ({id: string, open(o: object): Promise<{readNewest(o: object): Promise<object>, close(): Promise<void>|void}>}|null),
 *   resolve?: (url: string, signal?: AbortSignal) => Promise<string|undefined>,
 *   extraInfra?: string[],
 *   now?: () => number, waitMs?: number, pollMs?: number, delay?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   log?: (...args: unknown[]) => void, audit?: (entry: {site: string, senderDomain: string, runId: string}) => void,
 * }} options
 */
function createMailLinkService({core, settings, pickReader, resolve, extraInfra = [], now = Date.now, waitMs = WAIT_MS, pollMs = POLL_MS, delay = sleep, log = () => {}, audit = () => {}}) {
  const ml = () => core && core.mailLink;
  const mc = () => core && core.mailCode;
  const enabled = () => {
    try {
      const lib = ml();
      if (lib && typeof lib.mailLinksEnabled === 'function') return lib.mailLinksEnabled() === true;
      return settings.get('mailLinks', false) === true;
    } catch { return false; }
  };

  async function fetch({runId, tabId, profileId, pageUrl, askedAtMs, context, signal}) {
    const link = ml();
    const code = mc();
    if (!link || typeof link.decideMailLink !== 'function' || !code) return {ok: false, reason: 'unavailable', message: READER_FAILURES.unavailable, toolCode: 'blocked_by_policy'};
    const host = code.pageHost(pageUrl);
    const site = code.siteOfHost(host);
    const refuse = (reason, message) => ({ok: false, reason, message: message || link.linkRefusalText(reason, site), toolCode: 'blocked_by_policy'});
    if (!enabled()) return refuse('switch_off', 'Opening sign-in links from your mail is switched off. You can open the link yourself.');

    // the page first, without touching the mailbox
    const base = {pageUrl, pageContext: context, askedAtMs, extraInfra};
    const pre = await link.decideMailLink({...base, mails: [], nowMs: now()});
    if (!pre.ok && !RETRY_REASONS.has(pre.reason)) return refuse(pre.reason);
    if (!pre.ok && pre.reason === 'stale') return refuse('stale');
    const domains = code.senderDomainsFor(host);
    if (!domains.length) return refuse('bad_page');
    const reader = typeof pickReader === 'function' ? pickReader(profileId) : null;
    if (!reader) return {ok: false, reason: 'unsupported', message: READER_FAILURES.unsupported, toolCode: 'blocked_by_policy'};

    let session = null;
    try {
      session = await reader.open({profileId, signal});
    } catch (error) {
      const reason = error && error.reason && READER_FAILURES[error.reason] ? error.reason : 'unavailable';
      return {ok: false, reason, message: READER_FAILURES[reason], toolCode: 'blocked_by_policy'};
    }
    try {
      const deadline = now() + waitMs;
      let last = 'no_mail';
      for (;;) {
        if (signal && signal.aborted) return {ok: false, reason: 'cancelled', message: 'Stopped before the link was opened.', toolCode: 'cancelled'};
        let read;
        try {
          read = await session.readNewest({senderDomains: domains, sinceMs: askedAtMs - (code.DEFAULT_SKEW_MS || 20000), signal, wantLinks: true});
        } catch {
          read = {ok: false, reason: 'unavailable'};
        }
        if (!read || read.ok !== true) {
          const reason = read && read.reason && READER_FAILURES[read.reason] ? read.reason : 'unavailable';
          return {ok: false, reason, message: READER_FAILURES[reason], toolCode: 'blocked_by_policy'};
        }
        if (Array.isArray(read.mails) && read.mails.length) {
          const decision = await link.decideMailLink({
            ...base,
            mails: read.mails.map(m => ({from: m.from, subject: m.subject, text: m.text, afterRequest: m.afterRequest, receivedAtMs: m.receivedAtMs, links: Array.isArray(m.links) ? m.links : []})),
            nowMs: now(),
            used: code.usedMailKeys(),
            ...(typeof resolve === 'function' ? {resolve: url => resolve(url, signal)} : {}),
          });
          read.mails = null;
          if (decision.ok) {
            // the mail counts as used (and the open as audited) only when the vault has opened the link: a link that never opened leaves the mail unused
            let confirmed = false;
            const confirm = () => {
              if (confirmed) return;
              confirmed = true;
              code.rememberUsedMail(decision.mailKey);
              try { audit({site, senderDomain: decision.senderHost, runId}); } catch { /* an audit hook never changes the open */ }
              log('mail link opened for', site, 'from', decision.senderHost);
            };
            const secrets = [...new Set([...link.linkSecretsOf(decision.finalUrl), ...(decision.url !== decision.finalUrl ? link.linkSecretsOf(decision.url) : [])])];
            return {ok: true, finalUrl: decision.finalUrl, secrets, masked: link.maskLinkUrl(decision.finalUrl), senderHost: decision.senderHost, site, confirm};
          }
          if (!RETRY_REASONS.has(decision.reason)) return refuse(decision.reason);
          last = decision.reason;
        }
        if (now() >= deadline) return refuse(last === 'no_link' ? 'no_link' : 'no_mail');
        await delay(pollMs, signal);
      }
    } finally {
      try { await session.close(); } catch { /* the hidden page is gone with the window */ }
    }
  }

  return {fetch, enabled};
}

module.exports = {createMailLinkService, WAIT_MS, POLL_MS, READER_FAILURES};
