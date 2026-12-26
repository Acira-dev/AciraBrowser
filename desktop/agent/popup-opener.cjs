'use strict';
// R101 P3 (V14): which pop-up windows opened by an agent-held page keep `window.opener`. The sign-in and payment flows (a provider's window that hands its result back to the page that opened it)
// need it; every other pop-up could use it to move the agent's own tab to a look-alike page (reverse tabnabbing), so it gets none. Data-driven: the browser's own table of trusted
// sign-in / payment hosts (browser-services/popup-policy.cjs) plus the identity providers below.
const EXTRA = Object.freeze([
  'accounts.google.com', 'google.com', 'login.microsoftonline.com', 'login.live.com', 'microsoft.com', 'appleid.apple.com', 'idmsa.apple.com', 'apple.com',
  'github.com', 'facebook.com', 'twitter.com', 'x.com', 'linkedin.com', 'amazon.com', 'paypal.com', 'stripe.com', 'pay.google.com', 'slack.com', 'discord.com', 'dropbox.com',
]);
function hostOf(url) { try { return new URL(String(url)).hostname.toLowerCase(); } catch { return ''; } }
function inExtra(host) { return EXTRA.some(d => host === d || host.endsWith('.' + d)); }
/** true = the pop-up to this address keeps its opener: a known sign-in or payment host, an address shaped like a sign-in / consent / checkout step (the browser's own rule), or a pop-up of the opener's own site
 *  (the site can already move its own tab). Everything else (a third-party window) gets none. */
function keepsOpener(url, openerUrl) {
  const host = hostOf(url);
  if (!host) return false;
  if (inExtra(host)) return true;
  try {
    const policy = require('../browser-services/popup-policy.cjs'), target = new URL(String(url));
    if (policy.trustedHost(target) || policy.flowShaped(target)) return true; // the browser's table takes a URL object (a string was always refused: found by the real-app journey)
    if (openerUrl && policy.sameSite(new URL(String(openerUrl)), target)) return true;
  } catch { /* fall through: no opener */ }
  return false;
}
module.exports = { keepsOpener, EXTRA };
