// SPDX-License-Identifier: AGPL-3.0-only
/* Mail codes: the trusted service that finds the code the SITE e-mailed the person. Called only by vault-fill.cjs (never by a tool, the model or a page).
 *
 *   fetch({runId, tabId, profileId, pageUrl, askedAtMs, context, signal})
 *     -> {ok:true, code, senderDomain, site}          the one code to type; the caller types it and drops it
 *     -> {ok:false, reason, message, toolCode}         a FIXED sentence; never mail text, never a code
 *
 * What it does, in order: (1) the switch (setting `mailCodes`, default OFF) is read here again, so a flip stops it at once; (2) the page is judged WITHOUT touching the mailbox (a sensitive
 * site, a money or protection page, an expired request end here); (3) a reader (webmail in the person's own signed-in session; Gmail first) is asked for the newest messages from the
 * page's own sender domains that arrived after the page asked, a few times, for at most `waitMs`; (4) the deterministic matcher in agent-core (vault/mail-code/match.ts) decides: sender
 * domain, freshness, kind, links, exactly one code, once only. Several mails or several codes, a foreign sender, a payment or security wording: it stops and the person types the code.
 * The reader is an interface (`open({profileId, signal}) -> {readNewest({senderDomains, sinceMs, signal}), close()}`), so Outlook web or a mail connector can be added without touching this file.
 * Privacy: only the sender, the subject, a bounded body and the link hosts of up to three messages from the page's own sender domains are read, kept in memory for this call, and dropped.
 * Nothing of a mail is logged. The log line says only that a code was filled, for which site and from which sender domain. */
'use strict';

const WAIT_MS = 60 * 1000;
const POLL_MS = 5 * 1000;
const RETRY_REASONS = new Set(['no_mail', 'stale', 'no_code']);

const READER_FAILURES = {
  not_signed_in: 'Your mail is not open in this browser, so Acira could not look for the code. You can enter it yourself.',
  unavailable: 'Acira could not read your mail just now. You can enter the code yourself.',
  unsupported: 'Acira cannot read this kind of mail here. You can enter the code yourself.',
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
 *   core: {mailCode: object},
 *   settings: {get(key: string, fallback?: unknown): unknown},
 *   pickReader: (profileId: string) => ({id: string, open(o: {profileId: string, signal?: AbortSignal}): Promise<{readNewest(o: object): Promise<object>, close(): Promise<void>|void}>}|null),
 *   now?: () => number, waitMs?: number, pollMs?: number, delay?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   log?: (...args: unknown[]) => void, audit?: (entry: {site: string, senderDomain: string, runId: string}) => void,
 * }} options
 */
function createMailCodeService({core, settings, pickReader, now = Date.now, waitMs = WAIT_MS, pollMs = POLL_MS, delay = sleep, log = () => {}, audit = () => {}}) {
  const mc = () => core && core.mailCode;
  const enabled = () => { try { const lib = mc(); if (lib && typeof lib.mailCodesManagedOff === 'function' && lib.mailCodesManagedOff()) return false; return settings.get('mailCodes', false) === true; } catch { return false; } };

  async function fetch({runId, tabId, profileId, pageUrl, askedAtMs, context, signal}) {
    const lib = mc();
    if (!lib || typeof lib.decideMailCode !== 'function') return {ok: false, reason: 'unavailable', message: READER_FAILURES.unavailable, toolCode: 'blocked_by_policy'};
    const host = lib.pageHost(pageUrl);
    const site = lib.siteOfHost(host);
    const refuse = (reason, message) => ({ok: false, reason, message: message || lib.refusalText(reason, site), toolCode: 'blocked_by_policy'});
    if (!enabled()) return refuse('switch_off', 'Filling codes from your mail is switched off. You can enter the code yourself.');

    // the page first, without touching the mailbox
    const pre = lib.decideMailCode({pageUrl, pageContext: context, mails: [], askedAtMs, nowMs: now()});
    if (!pre.ok && !RETRY_REASONS.has(pre.reason)) return refuse(pre.reason);
    if (!pre.ok && pre.reason === 'stale') return refuse('stale');
    const domains = lib.senderDomainsFor(host);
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
        if (signal && signal.aborted) return {ok: false, reason: 'cancelled', message: 'Stopped before the code was filled.', toolCode: 'cancelled'};
        let read;
        try {
          read = await session.readNewest({senderDomains: domains, sinceMs: askedAtMs - (lib.DEFAULT_SKEW_MS || 20000), signal});
        } catch {
          read = {ok: false, reason: 'unavailable'};
        }
        if (!read || read.ok !== true) {
          const reason = read && read.reason && READER_FAILURES[read.reason] ? read.reason : 'unavailable';
          return {ok: false, reason, message: READER_FAILURES[reason], toolCode: 'blocked_by_policy'};
        }
        if (Array.isArray(read.mails) && read.mails.length) {
          const decision = lib.decideMailCode({pageUrl, pageContext: context, mails: read.mails, askedAtMs, nowMs: now(), used: lib.usedMailKeys()});
          read.mails = null;
          if (decision.ok) {
            // the mail counts as used (and the fill as audited) only when the caller has typed the code: a field that refused it leaves the mail unused
            let confirmed = false;
            const confirm = () => {
              if (confirmed) return;
              confirmed = true;
              lib.rememberUsedMail(decision.mailKey);
              try { audit({site, senderDomain: decision.senderDomain, runId}); } catch { /* an audit hook never changes the fill */ }
              log('mail code filled for', site, 'from', decision.senderDomain);
            };
            return {ok: true, code: decision.code, senderDomain: decision.senderDomain, site, confirm};
          }
          if (!RETRY_REASONS.has(decision.reason)) return refuse(decision.reason);
          last = decision.reason;
        }
        if (now() >= deadline) return refuse(last === 'no_code' ? 'no_code' : 'no_mail');
        await delay(pollMs, signal);
      }
    } finally {
      try { await session.close(); } catch { /* the hidden page is gone with the window */ }
    }
  }

  return {fetch, enabled};
}

module.exports = {createMailCodeService, WAIT_MS, POLL_MS, READER_FAILURES};
