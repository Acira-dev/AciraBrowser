// SPDX-License-Identifier: AGPL-3.0-only
/* PAY4 L3: tabs that are the PERSON's alone. A tab the person-side opener made (browser-host personTabs.open: Checkout, the billing portal, a provider's sign-in) is marked when it is made and is never listed,
 * read, captured, claimed or driven by the agent. The browser says it first (src/runtime/personPages.ts keeps the answer on the tab): `personOnly` while the tab shows a page of that flow, `personFlow` once the
 * flow is over, and then the tab is an ordinary one, but for the address it was opened with and a page whose own Back list still leads into the flow. For a tab that says neither (one from an earlier build, one
 * restored without the word) the marks kept here decide, by HOW the tab was opened, never by a list of addresses:
 *   - the id (it survives every navigation and redirect in the tab, "Reopen closed tab" and, kept on disk, a restart);
 *   - every tab such a tab opened, and every copy of one (tab.fromTab, the browser's own record of a page-made tab; it outlives picking another tab). A tab the person made by hand (tab.byHand) is a normal
 *     tab even when a payment tab was in front. A tab with neither record is judged by the tab it was opened from (tab.openerId): unknown origin stays hidden;
 *   - a tab at the very address one was opened with (Duplicate tab gives a new id). Payment and authorize addresses are one-time, so nothing else matches. Only a hash of the address is kept.
 * A mark kept here is only ever added; it is the browser's word that ends it for a tab. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const KEEP = 500; // the newest marks
const FILE = 'agent-person-only.json';

/** The history rule is the visit's own mark (PAY9: `personOnly`, written by the tab it was made in). This older, stricter extra stays for visits recorded before that mark and for a payment address opened in an
 * ordinary tab: such an address carries a live session (REVIEW-3 S2). Nothing is to be added here. */
const PAYMENT_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com']);
const isPayment = url => { try { return PAYMENT_HOSTS.has(new URL(String(url)).hostname); } catch { return false; } };
/** A tab that began as the New Tab page was opened by the person: a page can only open an address (main.cjs refuses any other). */
const startedEmpty = tab => tab.history?.[0] === 'acira://new';
const hashOf = url => {
  let href;
  try { href = new URL(String(url)).href; } catch { return null; }
  return /^https?:/.test(href) ? crypto.createHash('sha256').update(href).digest('hex') : null;
};

/** @param {{dir?: string, log?: (...args: any[]) => void}} opts `dir` = where the marks are kept between starts (none: this run only) */
function createPersonOnly({ dir, log = () => {} } = {}) {
  const file = dir ? path.join(dir, FILE) : null;
  const ids = new Set(), addresses = new Set();
  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const id of saved.ids || []) ids.add(String(id));
      for (const h of saved.addresses || []) addresses.add(String(h));
    } catch (error) { if (error.code !== 'ENOENT') log('person-only tabs: could not read the marks', error.message); }
  }
  const save = () => {
    if (!file) return;
    try { fs.writeFileSync(file, JSON.stringify({ ids: [...ids].slice(-KEEP), addresses: [...addresses].slice(-KEEP) })); } catch (error) { log('person-only tabs: could not keep the marks', error.message); }
  };
  const addId = id => { if (!ids.has(id)) { ids.add(id); save(); } };
  return {
    /** Before the tab is made, so there is no moment in which it is visible without the mark. */
    mark(id, url) {
      ids.add(id);
      const h = hashOf(url);
      if (h) addresses.add(h);
      save();
    },
    /** Is this the address such a tab was opened with? (It must not come back to the agent from the history.) */
    hasAddress(url) {
      if (isPayment(url)) return true;
      const h = addresses.size ? hashOf(url) : null;
      return Boolean(h && addresses.has(h));
    },
    /** @param backList the addresses in the Back list of the page the tab shows: undefined without a page, null when it does not say */
    has(tab, tabs, backList = () => undefined) {
      const isOpened = url => { const h = url && addresses.size ? hashOf(url) : null; return h !== null && addresses.has(h); };
      if (tab.personOnly === true) { addId(tab.id); return true; }
      if (tab.personFlow) { // the flow is over: only an address the page still reaches brings the tab back to the person
        if (isOpened(tab.url)) return true;
        const list = backList();
        return list === undefined ? false : list === null || list.some(url => isOpened(url) || tab.personFlow.includes(url));
      }
      if (!ids.size) return false;
      // the address it was opened with, anywhere in the tab's own history: a copy under another id (Duplicate, moved to another window) after the page moved on
      const opened = [tab.url, ...(tab.history || [])].some(isOpened);
      if (opened) { addId(tab.id); return true; }
      const from = t => t.fromTab || (t.byHand || startedEmpty(t) ? undefined : t.openerId);
      if (ids.has(tab.id)) {
        // PAY7 (REVIEW-3 F1): an earlier build marked the person's own New Tab when a payment tab was in front; such a stored mark is taken back
        if (!startedEmpty(tab) || tab.fromTab) return true;
        ids.delete(tab.id); save();
      }
      let opener = from(tab);
      for (let depth = 0; opener && depth < 8; depth++) {
        if (ids.has(opener)) { addId(tab.id); return true; }
        const parent = tabs.find(t => t.id === opener);
        opener = parent && from(parent);
      }
      return false;
    },
  };
}

module.exports = { createPersonOnly };
