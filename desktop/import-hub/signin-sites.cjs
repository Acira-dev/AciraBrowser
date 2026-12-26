'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// IMP-1: after an import, which of the sites the person uses most do they still have to SIGN IN to? A Chrome 127+ / Edge profile cannot hand over its
// cookies (app-bound encryption), so the person lands in Acira signed out everywhere. This is the list the panel offers as "Sign me in".
//
// Inputs are addresses and counts only: the imported history rows of THIS batch ({url}), the ORIGINS of the saved logins that were imported and
// the hosts of the cookies that were brought over. Never a user name, a password, a cookie value, a query string or a page title. The output is
// a short list of {host, loginUrl, visits, why}; the panel turns it into one fixed message the PERSON sends (they press the button), and the agent
// then opens each sign-in page and uses the existing hand-off: the person types the password or uses the vault with Windows Hello. The agent never
// types a password it does not have.

const MAX_SITES = 8;
const MIN_VISITS = 2;

// "/login", "/signin", "/accounts/login", "/users/sign_in", "/sso", "/oauth/authorize" ... on the same site
const LOGIN_PATH = /\/(?:log-?in|sign-?in|sign_in|signin|auth|authenticate|sso|oauth2?|session|accounts?\/(?:log-?in|sign-?in|sign_in))(?:[/?#]|$)/i;
// Sign-in-centric sites worth offering even when the history shows no sign-in page (the person is almost certainly signed in there).
const KNOWN = new Set([
  'google.com', 'microsoft.com', 'live.com', 'office.com', 'github.com', 'gitlab.com', 'amazon.com', 'amazon.de', 'amazon.co.uk', 'amazon.fr', 'facebook.com', 'linkedin.com',
  'twitter.com', 'x.com', 'instagram.com', 'netflix.com', 'paypal.com', 'dropbox.com', 'notion.so', 'slack.com', 'zoom.us', 'atlassian.net', 'figma.com', 'openai.com', 'anthropic.com',
]);
// Never offered: no account to sign in to, or sign-in is the search engine's own.
const NEVER = new Set(['wikipedia.org', 'duckduckgo.com', 'bing.com', 'baidu.com']);

/** "mail.google.com" -> "google.com"; "www.bbc.co.uk" -> "bbc.co.uk". */
function registrable(host) {
  const labels = String(host || '').toLowerCase().replace(/^\.+/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const last2 = labels.slice(-2).join('.');
  return /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(last2) ? labels.slice(-3).join('.') : last2;
}

function hostOf(value) {
  try { const u = new URL(String(value)); return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : ''; } catch { return ''; }
}

/** The sign-in page address WITHOUT query or fragment (they can hold tokens), https only. */
function loginAddress(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password) return '';
    return `https://${u.hostname.toLowerCase()}${u.pathname}`.slice(0, 300);
  } catch { return ''; }
}

/**
 * @param {{history?: Array<{url?: string}>, passwordOrigins?: string[], cookieHosts?: string[], max?: number}} input
 * @returns {Array<{host: string, loginUrl: string, visits: number, why: 'saved_login'|'login_page'|'known'}>}
 */
function signInSitesOf({ history = [], passwordOrigins = [], cookieHosts = [], max = MAX_SITES } = {}) {
  const urlsBy = new Map(); // registrable -> Set of distinct URLs (visits proxy: the importer keeps one row per URL)
  const loginBy = new Map(); // registrable -> first sign-in-looking address
  const hostBy = new Map(); // registrable -> most used host
  const hostCount = new Map();
  for (const row of Array.isArray(history) ? history : []) {
    const url = row && typeof row === 'object' ? row.url : '';
    const host = hostOf(url);
    if (!host) continue;
    const reg = registrable(host);
    if (!reg || NEVER.has(reg)) continue;
    if (!urlsBy.has(reg)) urlsBy.set(reg, new Set());
    urlsBy.get(reg).add(String(url).split('#')[0]);
    hostCount.set(host, (hostCount.get(host) || 0) + 1);
    const best = hostBy.get(reg);
    if (!best || hostCount.get(host) > (hostCount.get(best) || 0)) hostBy.set(reg, host);
    if (!loginBy.has(reg)) { try { if (LOGIN_PATH.test(new URL(String(url)).pathname)) { const a = loginAddress(url); if (a) loginBy.set(reg, a); } } catch { /* not a URL */ } }
  }
  const saved = new Set((Array.isArray(passwordOrigins) ? passwordOrigins : []).map((o) => registrable(hostOf(o))).filter(Boolean));
  const signedIn = new Set((Array.isArray(cookieHosts) ? cookieHosts : []).map((h) => registrable(String(h || '').replace(/^\./, ''))).filter(Boolean));
  const out = [];
  for (const [reg, urls] of urlsBy) {
    if (signedIn.has(reg)) continue; // its cookies came over: the person is most likely still signed in
    const visits = urls.size;
    const why = saved.has(reg) ? 'saved_login' : loginBy.has(reg) ? 'login_page' : KNOWN.has(reg) ? 'known' : '';
    if (!why) continue;
    if (visits < MIN_VISITS && why !== 'saved_login') continue;
    const host = hostBy.get(reg) || reg;
    out.push({ host, loginUrl: loginBy.get(reg) || `https://${host}/`, visits, why });
  }
  const rank = { saved_login: 0, login_page: 1, known: 2 };
  out.sort((a, b) => b.visits - a.visits || rank[a.why] - rank[b.why] || a.host.localeCompare(b.host));
  return out.slice(0, Math.max(0, Math.min(MAX_SITES, Number(max) || MAX_SITES)));
}

module.exports = { signInSitesOf, registrable, loginAddress, MAX_SITES };
