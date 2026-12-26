// SPDX-License-Identifier: AGPL-3.0-only
// PAY1: the page's prices as a person reads them, one line per price, for the amount reader (policy/amount.ts).
//
// Why this exists: the accessibility tree and `innerText` break a price that a shop builds from several elements (whole / separator / fraction / currency symbol, superscript cents, one
// element per digit) into pieces on separate lines, and the old reader took the first piece for the whole ("$1" for "$150.48"). This reader runs IN THE PAGE and joins the pieces of one
// price by the structure of the page (the smallest element whose whole text is one price), judges where a fraction sits (a separator, a superscript, a style-generated separator), and says
// plainly when it cannot: a price whose pieces do not join into one number (digits in separate elements with no separator, a fraction it cannot place) and a picture where a price
// would be are written as the unreadable mark (UNREADABLE_MARK), never as a number. A struck-through price (an old price) is left out. Read-only; the page is not changed.
//
// Output: each price with the line it sits in ("Order total: $150.48"), rows in page order, so the label and the amount of a line stay together even when the page puts them in separate cells.
// The text language (labels, which price is the total, per-month prices, number formats) is policy/amount.ts's: this file only joins pieces and marks what it cannot read.

/** The function that runs in the page. Plain source text (no helpers a bundler could add); returns an array of strings. Exported as text so a test can run it in a real browser. */
export const PRICE_READER_FN = `function () {
  var MARK = '\\u27e6?\\u27e7';
  var body = document.body;
  if (!body) return [];
  var started = Date.now();
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, TITLE: 1, META: 1, LINK: 1, OPTION: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1 };
  var MEDIA = { IMG: 1, SVG: 1, CANVAS: 1, PICTURE: 1, VIDEO: 1, OBJECT: 1, EMBED: 1 };
  var MAX_ATOM = 40, MAX_ROW = 140, MAX_ROWS = 120;
  function cs(el, pseudo) { try { return getComputedStyle(el, pseudo || null); } catch (e) { return null; } }
  function shown(el) {
    if (el.checkVisibility) { try { return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }); } catch (e) {} }
    var s = cs(el);
    return !s || !(s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || s.opacity === '0');
  }
  function isStruck(el) {
    if (/^(DEL|S|STRIKE)$/.test(el.tagName)) return true;
    var s = cs(el);
    return !!(s && s.textDecorationLine && s.textDecorationLine.indexOf('line-through') >= 0);
  }
  function kids(el) { return el.shadowRoot ? Array.prototype.slice.call(el.shadowRoot.childNodes) : Array.prototype.slice.call(el.childNodes); }
  function blockish(el) {
    var s = cs(el);
    var d = s ? s.display : 'inline';
    return !(d === 'inline' || d === 'inline-block' || d === 'inline-flex' || d === 'inline-grid' || d === 'contents' || d === 'ruby' || d === 'inline-table');
  }
  function pseudoText(el, which) {
    var s = cs(el, which);
    var c = s ? s.content : '';
    if (!c || c === 'none' || c === 'normal') return '';
    var m = /^"([^"]*)"$|^'([^']*)'$/.exec(c);
    return m ? (m[1] !== undefined ? m[1] : m[2]) : '';
  }
  function squash(t) { return String(t).replace(/\\s+/g, ' ').trim(); }
  var MONEYISH = /^[^\\d]{0,8}\\d[\\d.,\\u00a0\\u202f' ]*\\d?[^\\d]{0,8}$/;
  var CURRENCY = /[$\\u20ac\\u00a3\\u00a5\\u20b9\\u20a9]|\\b[A-Z]{3}\\b/;
  function isAtomEl(el) {
    if (SKIP[el.tagName] || MEDIA[el.tagName]) return false;
    var tc = squash(el.textContent || '');
    return tc.length > 0 && tc.length <= MAX_ATOM && MONEYISH.test(tc) && CURRENCY.test(tc);
  }
  // the text of ONE price from its pieces: a fraction is placed by a separator in the text, by a superscript (tag or style) or by a style-generated separator;
  // two pieces whose digits meet with nothing between them, or a picture, make the price unreadable (never a guess)
  function atomText(root) {
    var pieces = [];
    var bad = false;
    (function walk(el, raised) {
      if (!shown(el) || SKIP[el.tagName]) return;
      if (MEDIA[el.tagName]) { bad = true; return; }
      if (isStruck(el)) return;
      var s = cs(el);
      var r = raised || el.tagName === 'SUP' || !!(s && /^(super|top|text-top)$/.test(s.verticalAlign));
      var b = pseudoText(el, '::before');
      if (b) pieces.push({ t: b, raised: r });
      var ks = kids(el);
      for (var i = 0; i < ks.length; i++) {
        var n = ks[i];
        if (n.nodeType === 3) { if (n.nodeValue) pieces.push({ t: n.nodeValue, raised: r }); }
        else if (n.nodeType === 1) walk(n, r);
      }
      var a = pseudoText(el, '::after');
      if (a) pieces.push({ t: a, raised: r });
    })(root, false);
    if (bad) return MARK;
    var out = '';
    for (var j = 0; j < pieces.length; j++) {
      var raw = String(pieces[j].t).replace(/\\s+/g, ' ');
      var t = raw.trim();
      if (!t) { out += ' '; continue; }
      if (/^\\s/.test(raw)) out += ' ';
      if (pieces[j].raised && /^\\d{1,2}$/.test(t) && /\\d$/.test(out)) {
        if (t.length !== 2) return MARK;
        out += '.' + t;
      } else if (/^\\d/.test(t) && /\\d$/.test(out)) {
        return MARK;
      } else {
        out += t;
      }
      if (/\\s$/.test(raw)) out += ' ';
    }
    return squash(out);
  }
  // 1) the prices: climb from every text node with a digit to the highest small element whose whole text is one price
  var atoms = [];
  var seen = [];
  var walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  var count = 0;
  var node;
  while ((node = walker.nextNode())) {
    if (++count > 4000 || Date.now() - started > 400) break;
    if (!/\\d/.test(node.nodeValue || '')) continue;
    var start = node.parentElement;
    if (!start || SKIP[start.tagName] || seen.indexOf(start) >= 0) continue;
    var cur = start;
    var best = isAtomEl(cur) ? cur : null;
    for (var up = 0; up < 5; up++) {
      var p = cur.parentElement;
      if (!p || p === body || p.childNodes.length > 14) break;
      var ptc = squash(p.textContent || '');
      if (ptc.length > MAX_ATOM) break;
      if (isAtomEl(p)) best = p;
      cur = p;
    }
    if (!best) continue;
    if (!shown(best) || !best.parentElement || best.closest('del,s,strike')) continue;
    seen.push(start);
    if (atoms.indexOf(best) < 0) atoms.push(best);
  }
  atoms = atoms.filter(function (a) { return !atoms.some(function (o) { return o !== a && o.contains(a); }) && isStruck(a) === false; });
  var atomText0 = new Map();
  atoms.forEach(function (a) { atomText0.set(a, atomText(a)); });
  // a price whose text is struck through inside (an old price in a "was" element) has no live text left: it is not a price of the page
  atoms = atoms.filter(function (a) { return atomText0.get(a) !== ''; });
  // 2) pictures that could be a price (an image with no text of its own, of a size a price has)
  var images = [];
  var pics = body.querySelectorAll('img,svg,canvas,picture,video,object,embed');
  for (var k = 0; k < pics.length && images.length < 60; k++) {
    var im = pics[k];
    if (!shown(im)) continue;
    var rc = im.getBoundingClientRect();
    if (rc.width < 30 || rc.height < 10) continue;
    if (atoms.some(function (a) { return a.contains(im); })) continue;
    images.push(im);
  }
  var units = atoms.map(function (a) { return { el: a, atom: true }; }).concat(images.map(function (i) { return { el: i, atom: false }; }));
  units.sort(function (x, y) { return x.el === y.el ? 0 : (x.el.compareDocumentPosition(y.el) & 4) ? -1 : 1; });
  function atomKeysIn(p) {
    var keys = [];
    atoms.forEach(function (a) { if (p.contains(a)) { var t = atomText0.get(a).replace(/[^\\d.,$\\u20ac\\u00a3\\u00a5\\u20b9\\u20a9]/g, ''); if (keys.indexOf(t) < 0) keys.push(t); } });
    return keys;
  }
  function imagesIn(p) { return images.filter(function (i) { return p.contains(i); }).length; }
  // 3) the row of a price: the largest element that holds that price alone (several copies of the same price count as one) and is short
  function rowOf(u) {
    var row = u.el;
    while (true) {
      var p = row.parentElement;
      if (!p || p === body || p === document.documentElement) break;
      if (squash(p.textContent || '').length > MAX_ROW) break;
      if (atomKeysIn(p).length > (u.atom ? 1 : 0) || imagesIn(p) > 1) break;
      row = p;
    }
    return row;
  }
  function render(rowEl) {
    var out = '';
    (function walk(n, struck) {
      if (n.nodeType === 3) { out += String(n.nodeValue).replace(/\\s+/g, ' '); return; }
      if (n.nodeType !== 1) return;
      if (!shown(n) || SKIP[n.tagName]) return;
      if (struck || isStruck(n)) return;
      if (MEDIA[n.tagName]) { out += ' ' + MARK + ' '; return; }
      if (atomText0.has(n)) { out += ' ' + atomText0.get(n) + ' '; return; }
      var b = blockish(n);
      if (b) out += ' ';
      var bf = pseudoText(n, '::before');
      if (bf) out += bf;
      var ks = kids(n);
      for (var i = 0; i < ks.length; i++) walk(ks[i], false);
      var af = pseudoText(n, '::after');
      if (af) out += af;
      if (b) out += ' ';
    })(rowEl, false);
    return squash(out);
  }
  var rows = [];
  for (var m = 0; m < units.length && rows.length < MAX_ROWS; m++) {
    if (Date.now() - started > 700) break;
    var line = render(rowOf(units[m]));
    if (line && rows.indexOf(line) < 0) rows.push(line);
  }
  return rows;
}`

/** The page's price lines (see the top of this file) through a CDP `Runtime.evaluate`; `undefined` when the page could not be read (the caller then has no live reading: it never falls back to an old one). */
export async function readPriceRows(evaluate: (expression: string) => Promise<unknown>): Promise<string[] | undefined> {
  try {
    const value = await evaluate(`(${PRICE_READER_FN})()`)
    return Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : undefined
  } catch {
    return undefined
  }
}
