'use strict';
// Which pages Acira leaves exactly as the engine makes them (15.1). Before a page's own scripts run, Acira's page-start preloads replace some of the page's
// functions: the website language and fingerprint protection, Acira's message boxes (alert, confirm, prompt), the answers to "may I?" questions, the player's
// Previous / Next, the camera and microphone indicator, notifications in Acira's panel, the notice about protected video, the clipboard warning and the passkey guard. A page can see that they are
// not the engine's. Most never look; a page that checks its browser (Google AI Studio does, before it hands out API keys) may refuse to work. This is the one
// place that decides which of them stay in a frame:
//   helpers   everything above except the two below
//   warnings  the clipboard warning on scam pages (page-risk-preload.cjs); it has its own switch in Settings
//   passkeys  the passkey guard (passkey-guard-preload.cjs)
// Everything off for the pages in ATTESTED_PAGE_HOSTS (authentication-compatibility.cjs), by the frame's own address. "Keep web pages unchanged" (Settings, for every
// website; the site panel, for one) switches off the helpers for the page and its frames; the scam warning keeps its own switch, and the passkey guard stays on
// every such page: without it Windows opens its passkey dialog by itself on any sign-in page that asks for one in the background, and a Mac page waits for a
// passkey that never comes. Nothing changes in a Tor session. Blocking is not decided here.
const { attestedGooglePage } = require('./authentication-compatibility.cjs');
const CHANNEL = 'acira:page-changes';
const ALL = Object.freeze({ helpers: true, warnings: true, passkeys: true }), NONE = Object.freeze({ helpers: false, warnings: false, passkeys: false });

/** The website a frame belongs to: its own address, the address inside a blob: one, the origin it was made with for an empty one (about:blank: a page makes one to read
 * the engine's functions fresh), its parent's for a srcdoc or a still nameless frame. '' when it has none. */
function frameAddress(frame) {
  let at = frame;
  for (let depth = 0; at && depth < 8; depth++) {
    const url = String(at.url || '');
    if (/^blob:https?:/i.test(url)) return url.slice(5);
    if (url && !/^about:(?:blank|srcdoc)/i.test(url)) return url;
    const origin = String(at.origin || '');
    if (/^https?:\/\//i.test(origin)) return origin + '/';
    at = at.parent;
  }
  return '';
}

function pageChanges({ tor = false, unchanged = false, frameUrl = '' } = {}) {
  if (tor) return ALL;
  if (attestedGooglePage(frameUrl)) return NONE;
  if (unchanged) return { helpers: false, warnings: true, passkeys: true };
  return ALL;
}

module.exports = { pageChanges, frameAddress, CHANNEL, ALL, NONE };
