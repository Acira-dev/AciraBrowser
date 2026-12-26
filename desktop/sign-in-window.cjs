'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// R101 N8 (spec 105 section 4.4): the pure parts of the compact sign-in window of first-run setup (main.cjs `signInWindowHost`): which addresses it may open and where it sits.

/** The sign-in page's address, or null: https only (a loopback http address in a test run), never another scheme. */
function signInAddress(url) {
  let page;
  try { page = new URL(String(url)); } catch { return null; }
  if (page.protocol === 'https:') return page.href;
  if (page.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(page.hostname)) return page.href;
  return null;
}

/** 660 wide and up to 720 tall (never larger than the setup window), centred on the setup window. The window is the browser's Focus view as "back + address, no tabs" (App.tsx: no tab chip, tab-count button or Home), and
 * its address field must show a provider's whole host (auth.openai.com, accounts.google.com). Measured in the real window (one tab, agent off): with the tab chip the room for the host + page words was 62 px at 520 and
 * stepped oddly between 640 and 720; without it, 136 px at 520 (the 102 px host fits) and the field's own 220 px cap (152 px of text) from 600 up. 660 sits inside that flat part. */
function signInBounds(parent) {
  const width = Math.min(660, Math.round(parent.width));
  const height = Math.min(720, Math.round(parent.height));
  return { x: Math.round(parent.x + (parent.width - width) / 2), y: Math.round(parent.y + (parent.height - height) / 2), width, height };
}

module.exports = { signInAddress, signInBounds };
