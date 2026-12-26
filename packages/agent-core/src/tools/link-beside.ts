// SPDX-License-Identifier: AGPL-3.0-only
// IDLINK1 (RULED 15 Dec 2026 by the team; real run REAL26: a shop helper looked at its search page with `grep` and `find_elements` only, never `read`, so no address of any product was ever printed
// to it; it wrote /ip/<id> from the ids it had, and 12 of 12 addresses were refused or asked). A match of `grep` (over the snapshot) or `find_elements` that IS a link, is INSIDE one, or HOLDS one now shows
// that link's address, the address the page itself shows (the browser's resolved href), so the model can open exactly it and the run records it as a link it read (dispatcher noteSeenUrls scans the tool's text,
// like the text of `read`). Same conditions as `read` (cdp/content-markdown.ts hidden / unseen): a link that is not rendered, is hidden, transparent, pushed far off the page (absolute / fixed, 1000 px past the edge: SEC-R27) or no bigger than a pixel is NOT shown and so never recorded. A link COVERED by another element is not tested: `read` does not test it either.
// Only web addresses. Nothing here is a list of sites, vendors or words.

/** Page-side helpers (ES5, no backslashes: this text is placed inside a template string). `acLinkBeside(el)` = the visible http(s) address of the link `el` is inside of, else of the first visible link inside `el`, else ''. */
export const LINK_BESIDE_JS = `
function acLinkVisible(el) {
  try {
    for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
      var s = getComputedStyle(e);
      if (s.display === 'none' || e.hidden || e.getAttribute('aria-hidden') === 'true' || parseFloat(s.opacity) < 0.05) return false;
      if (s.position === 'absolute' || s.position === 'fixed') { var pr = e.getBoundingClientRect(); if (pr.right < -1000 || pr.bottom < -1000) return false; }
    }
    if (getComputedStyle(el).visibility === 'hidden') return false;
    var r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  } catch (e2) { return false; }
}
function acLinkOf(a) {
  try {
    var h = a.href;
    if (typeof h !== 'string' || !(h.indexOf('http://') === 0 || h.indexOf('https://') === 0)) return '';
    return acLinkVisible(a) ? h : '';
  } catch (e3) { return ''; }
}
function acLinkBeside(el) {
  try {
    var up = el.closest ? el.closest('a[href]') : null;
    if (up) return acLinkOf(up);
    var ds = el.querySelectorAll ? el.querySelectorAll('a[href]') : [];
    for (var i = 0; i < ds.length && i < 12; i++) { var h = acLinkOf(ds[i]); if (h) return h; }
  } catch (e4) { /* none */ }
  return '';
}
`

/** The function `Runtime.callFunctionOn` runs with `this` = the element of a snapshot ref. */
export const LINK_BESIDE_FN = `function(){${LINK_BESIDE_JS} return acLinkBeside(this);}`

/** A longer address is not shown (a cut address would be a different address); the model reads the page for it. */
export const LINK_ADDRESS_MAX = 800

/**
 * What follows a match: ` -> <address>`; the address once per result (a tile's picture and its title are the same link: `(same link as [n])` / `(same link as above)` costs a few characters, not a second address).
 * `first` = where this address was first printed (a label such as `[3]`, or `above`).
 */
export function linkTail(address: string | undefined, first?: string): string {
  if (!address) return ''
  if (first !== undefined) return ` -> (same link as ${first})`
  if (address.length > LINK_ADDRESS_MAX) return ` -> (a link longer than ${LINK_ADDRESS_MAX} characters: read the page for it)`
  return ` -> ${address}`
}
