'use strict';
// Keep Chromium's compatible/reduced UA and identify the browser accurately.
// The framework token is implementation detail; the Acira product token must not
// be removed to impersonate Chrome, especially on accounts.google.com.
const APP_VERSION = require('../../package.json').version.replace(/-agentic\.\d+$/, ''); // an installer's own build number never reaches a website
const APP_TOKENS = /\s(?:AciraBrowser|acira-browser|Electron)\/\S+/g;
const ENGINE = 'AppleWebKit/537.36 (KHTML, like Gecko)'; // Chromium's own, the same in every version
/** Electron writes no Chrome token for a program whose file properties carry the product's name but Electron's version (a branded copy a launcher runs), and Google refuses that. Only a Chromium string that
 *  carries one of our own tokens is given the token back, where Chromium writes it; curl, Firefox, Safari and an empty string are not ours. */
function withChromeToken(userAgent, chromeVersion) {
  const major = /^(\d+)\./.exec(String(chromeVersion || ''))?.[1];
  if (!major || !userAgent.includes(ENGINE + ' ') || userAgent.search(APP_TOKENS) < 0) return userAgent;
  return userAgent.replace(ENGINE, `${ENGINE} Chrome/${major}.0.0.0`);
}
function chromeUserAgent(userAgent, version = APP_VERSION, chromeVersion = process.versions.chrome) {
  if (typeof userAgent !== 'string') return userAgent;
  if (!userAgent.includes('Chrome/')) userAgent = withChromeToken(userAgent, chromeVersion);
  if (!userAgent.includes('Chrome/')) return userAgent;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new TypeError('A valid Acira version is required.');
  return userAgent.replace(APP_TOKENS, '').replace(/Chrome\/(\d+)\.\d+\.\d+\.\d+/, 'Chrome/$1.0.0.0') + ' AciraBrowser/' + version;
}
/** Sets the application-wide fallback user agent before any session exists. `ACIRA_KEEP_ELECTRON_UA=1` keeps Electron's own (for comparisons). */
function applyChromeUserAgent(app, env = process.env) {
  if (env.ACIRA_KEEP_ELECTRON_UA === '1') return app.userAgentFallback;
  app.userAgentFallback = chromeUserAgent(app.userAgentFallback);
  return app.userAgentFallback;
}
/** Tor sessions never carry the product token: a version in the user agent would single Tor users out from everyone else on Tor. Call before the session's first page. */
function torUserAgent(userAgent) { return typeof userAgent === 'string' ? userAgent.replace(APP_TOKENS, '') : userAgent; }
function applyTorUserAgent(session) { const current = session.getUserAgent(), clean = torUserAgent(current); if (clean !== current) session.setUserAgent(clean); }
module.exports = { chromeUserAgent, applyChromeUserAgent, torUserAgent, applyTorUserAgent };
