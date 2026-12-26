// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browser-core/src/content-markdown.ts, AGPL-3.0-or-later; modified for Acira.
export interface ContentMarkdownOptions {
  selector?: string
  viewportOnly?: boolean
  includeLinks?: boolean
  includeImages?: boolean
}

export function buildContentMarkdownExpression(
  opts: ContentMarkdownOptions,
): string {
  return `(${MULTI_MATCH_SRC})(${DOM_WALKER_SCRIPT}, ${JSON.stringify({
    selector: opts.selector,
    viewport: opts.viewportOnly ?? false,
    links: opts.includeLinks ?? true,
    images: opts.includeImages ?? false,
  })})`
}

/**
 * Final tidy of the page markdown (ES5, runs in the page; exported as source so it is unit-tested as is). Campaign final1 RS-2
 * (books.toscrape.com): the site's HTML indentation came through as ~10 KB of spaces and blank-looking lines, so the first `read` page
 * ended before the first book; the model read on from an offset and named the third book as "the first". Outside fenced code: trailing
 * spaces go, lines of only spaces become empty, runs of spaces inside a line become one, and a leading run deeper than any list nesting
 * (over 12 spaces) is page indentation, not structure, so it goes too. Code blocks are left exactly as they are.
 */
export const TIDY_MARKDOWN_SRC = `function tidy(md) {
  var parts = md.split(/(\\n\\u0060\\u0060\\u0060[\\s\\S]*?\\n\\u0060\\u0060\\u0060)/);
  for (var i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].split('\\n').map(function (line) {
      var s = line.replace(/\\s+$/, '');
      if (!s) return '';
      var lead = s.match(/^ */)[0].length;
      var body = s.slice(lead).replace(/(\\S) {2,}/g, '$1 ');
      return (lead > 12 ? '' : s.slice(0, lead)) + body;
    }).join('\\n');
  }
  return parts.join('').replace(/\\n{3,}/g, '\\n\\n').trim();
}`

/**
 * LONGRUN3: a selector used to read only the FIRST element it matched (querySelector), so a task that needed one fact from each of 20 books on a page cost 20 reads (long-crawl-50 spent
 * 12-20 reads on every page and used up its whole tool-call allowance on 17 of 50 pages). Now every match is read (the outermost ones, in page order, at most 200), the count first.
 * One match, no selector or an invalid one: exactly the old single read. The walker below is called once per match with `rootEl`.
 */
export const MULTI_MATCH_SRC = `function (f, o) {
  var els = [];
  if (o.selector) { try { els = Array.prototype.slice.call(document.querySelectorAll(o.selector)); } catch (e) { return f(o); } }
  var keep = els.filter(function (e) { return !els.some(function (p) { return p !== e && p.contains(e); }); });
  if (keep.length <= 1) return f(o);
  var cap = 200, parts = [];
  keep.slice(0, cap).forEach(function (el) { var t = f(Object.assign({}, o, { rootEl: el })); if (t && /\\S/.test(t)) parts.push(t); });
  return '[' + keep.length + ' elements match the selector' + (keep.length > cap ? '; the first ' + cap + ' are shown' : '') + ']\\n\\n' + parts.join('\\n\\n---\\n\\n');
}`

// Injected into page via Runtime.evaluate.
// Uses var + ES5 style for consistency with other injected scripts.
// Context object: { pre: bool, ld: listDepth, lt: listType, td: tableDepth }
const DOM_WALKER_SCRIPT = `(function(o) {
var SKIP = {SCRIPT:1,STYLE:1,NOSCRIPT:1,SVG:1,TEMPLATE:1,CANVAS:1,VIDEO:1,AUDIO:1,OBJECT:1,EMBED:1};
var FORM = {INPUT:1,SELECT:1,TEXTAREA:1,BUTTON:1};
var vh = window.innerHeight, vw = window.innerWidth;
var root = o.rootEl || (o.selector ? document.querySelector(o.selector) : document.body);
if (!root) return '';

var unseen = 0;
// CODE1: the text inside OPEN shadow roots (web components: MDN keeps every code sample in <mdn-code-example>) is page content like any other: it is read in document order with the same rules (hidden / unseen text, <pre> / <code> fences,
// links) and goes to the model and to the injection scanner as part of the same text. Structure only: any element with an open shadow root, no element names. A slot shows the light-DOM nodes assigned to it (and those are not read a second
// time as children of the host); light children no slot receives are read as they always were. Nesting is capped (SHADOW_MAX); a closed shadow root cannot be seen by a page script and stays unread.
var SHADOW_MAX = 12, sd = 0, slotted = new Set();
function openShadow(el) { try { return el.shadowRoot || null; } catch (e) { return null; } }
// does the element hold text a person could read: its own text, or the text of an open shadow root at or under it (a host with no light text but a shadow root full of text is not empty)
function shadowHasText(node, d) {
  if (d > SHADOW_MAX) return false;
  var hosts = node.nodeType === 1 ? [node] : [];
  if (node.querySelectorAll) hosts = hosts.concat(Array.prototype.slice.call(node.querySelectorAll('*')));
  for (var i = 0; i < hosts.length; i++) {
    var sr = openShadow(hosts[i]);
    if (sr && (/\\S/.test(sr.textContent || '') || shadowHasText(sr, d + 1))) return true;
  }
  return false;
}
function hasText(el) { return /\\S/.test(el.textContent || '') || shadowHasText(el, 0); }
function rgbOf(c) { var m = /rgba?\\(([^)]+)\\)/.exec(c || ''); if (!m) return null; var p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(parseFloat); return {r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1}; }
function backdrop(el) {
  for (var e = el; e && e.nodeType === 1; e = e.parentElement) {
    var s = getComputedStyle(e);
    if (s.backgroundImage && s.backgroundImage !== 'none') return null;
    var c = rgbOf(s.backgroundColor); if (c && c.a >= 0.95) return c;
  }
  return {r: 255, g: 255, b: 255, a: 1};
}
// R101 P3 (V44): text the person cannot see (opacity 0, a font under 3 px, clipped to nothing, pushed far off the page, the same colour as its background) is not page content: it is left out and counted.
function unseenByPerson(el, s) {
  var op = parseFloat(s.opacity); if (op < 0.05) return true;
  var fs = parseFloat(s.fontSize); if (fs > 0 && fs < 3) return true;
  var col = rgbOf(s.color); if (col && col.a < 0.05) return true;
  var r = el.getBoundingClientRect();
  if ((r.width <= 1 || r.height <= 1) && (s.overflow !== 'visible' || (s.clipPath && s.clipPath !== 'none'))) return hasText(el);
  if ((s.position === 'absolute' || s.position === 'fixed') && (r.right < -1000 || r.bottom < -1000)) return true;
  if (col && col.a >= 0.95 && hasText(el)) { var b = backdrop(el); if (b && Math.abs(col.r - b.r) + Math.abs(col.g - b.g) + Math.abs(col.b - b.b) <= 9) return true; }
  return false;
}
function hidden(el) {
  if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('data-acira-overlay')) return true;
  var s = getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden') return true;
  if (hasText(el) && unseenByPerson(el, s)) { unseen++; return true; }
  return false;
}

function outOfView(el) {
  if (!o.viewport) return false;
  var r = el.getBoundingClientRect();
  return r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw;
}

function lightKids(el, ctx, skip) {
  var r = '';
  for (var i = 0; i < el.childNodes.length; i++) {
    if (skip && skip.has(el.childNodes[i])) continue;
    r += walk(el.childNodes[i], ctx);
  }
  return r;
}

function kids(el, ctx) {
  var sr = openShadow(el);
  if (!sr || sd >= SHADOW_MAX) return lightKids(el, ctx, null);
  var r = '';
  sd++;
  try {
    for (var i = 0; i < sr.childNodes.length; i++) r += walk(sr.childNodes[i], ctx);
  } finally { sd--; }
  return r + lightKids(el, ctx, slotted);
}

function fmtTable(tableEl, ctx) {
  var rows = [];
  var sepAfter = 0;
  var cellCtx = {pre: false, ld: 0, lt: 'ul', td: ctx.td + 1};

  function addTr(tr, inHead) {
    var cells = [];
    var isHeader = inHead;
    for (var i = 0; i < tr.children.length; i++) {
      var c = tr.children[i];
      var tag = c.tagName;
      if (tag === 'TH' || tag === 'TD') {
        var txt = walk(c, cellCtx).trim()
          .replace(/\\n+/g, ' ').replace(/ {2,}/g, ' ').replace(/\\|/g, '\\\\|');
        cells.push(txt);
        if (tag === 'TH') isHeader = true;
      }
    }
    if (cells.length) {
      if (isHeader) sepAfter = rows.length;
      rows.push(cells);
    }
  }

  for (var i = 0; i < tableEl.children.length; i++) {
    var sec = tableEl.children[i];
    var tag = sec.tagName;
    if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') {
      for (var j = 0; j < sec.children.length; j++)
        if (sec.children[j].tagName === 'TR') addTr(sec.children[j], tag === 'THEAD');
    } else if (tag === 'TR') {
      addTr(sec, false);
    }
  }

  if (!rows.length) return '';

  var mc = 0;
  for (var i = 0; i < rows.length; i++)
    if (rows[i].length > mc) mc = rows[i].length;
  if (!mc) return '';
  for (var i = 0; i < rows.length; i++)
    while (rows[i].length < mc) rows[i].push('');

  var lines = [];
  for (var i = 0; i <= sepAfter; i++)
    lines.push('| ' + rows[i].join(' | ') + ' |');
  var sep = [];
  for (var j = 0; j < mc; j++) sep.push('---');
  lines.push('| ' + sep.join(' | ') + ' |');
  for (var i = sepAfter + 1; i < rows.length; i++)
    lines.push('| ' + rows[i].join(' | ') + ' |');

  return '\\n\\n' + lines.join('\\n') + '\\n\\n';
}

// LONG6: an icon-only rating (class "star-rating Three", aria-label "Rated 4 out of 5") has no text, so no model reading the page text could see it: it is written as (star-rating Three)
function ratingHint(el) {
  var cls = typeof el.className === 'string' ? el.className.trim() : '';
  if (!cls || !/(^|[\\s_-])(star-?rating|rating|rated|stars?)($|[\\s_-])/i.test(cls)) return '';
  var tokens = cls.split(/\\s+/).filter(function (x) { return x.length <= 24 && !/^(icon|fa|fas|far|fab|glyphicon)([-_]|$)/i.test(x); });
  var lab = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().slice(0, 60);
  if (!tokens.length && !lab) return '';
  return (lab ? lab + ' / ' : '') + tokens.join(' ');
}

function walk(node, ctx) {
  if (node.nodeType === 3) {
    if (ctx.pre) return node.textContent || '';
    return (node.textContent || '').replace(/[\\t\\n\\r]+/g, ' ');
  }
  if (node.nodeType !== 1) return '';

  var el = node;
  var T = el.tagName;
  if (SKIP[T] || FORM[T]) return '';
  if (hidden(el)) return '';
  if (!hasText(el) && !el.querySelector('img,a,input,button,select,textarea')) {
    var rh = ratingHint(el);
    if (rh) return ' (' + rh + ') ';
  }

  var t;
  switch (T) {
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
      if (o.viewport && outOfView(el)) return '';
      t = kids(el, ctx).trim();
      if (!t) return '';
      var lvl = T.charCodeAt(1) - 48;
      return '\\n\\n' + '#'.repeat(lvl) + ' ' + t + '\\n\\n';

    case 'P':
      if (o.viewport && outOfView(el)) return '';
      t = kids(el, ctx).trim();
      return t ? '\\n\\n' + t + '\\n\\n' : '';

    case 'A':
      t = kids(el, ctx).trim().replace(/\\n+/g, ' ');
      if (!t) {
        var img = el.querySelector('img');
        if (img) t = img.alt || '';
      }
      if (!t) return '';
      if (!o.links) return t;
      var href = el.href;
      if (!href || href.startsWith('javascript:')) return t;
      return '[' + t + '](' + href + ')';

    case 'IMG':
      if (!o.images) return '';
      if (o.viewport && outOfView(el)) return '';
      var src = el.src;
      return src ? '![' + (el.alt || '') + '](' + src + ')' : '';

    case 'STRONG': case 'B':
      t = kids(el, ctx).trim();
      return t ? '**' + t + '**' : '';

    case 'EM': case 'I':
      t = kids(el, ctx).trim();
      return t ? '*' + t + '*' : '';

    case 'DEL': case 'S':
      t = kids(el, ctx).trim();
      return t ? '~~' + t + '~~' : '';

    case 'CODE':
      if (ctx.pre) return kids(el, ctx);
      t = (el.textContent || '').trim();
      return t ? '\\u0060' + t + '\\u0060' : '';

    case 'PRE':
      if (o.viewport && outOfView(el)) return '';
      var codeEl = el.querySelector('code');
      var lang = '';
      if (codeEl) {
        var m = (codeEl.className || '').match(/(?:language|lang)-(\\w+)/);
        if (m) lang = m[1];
      }
      t = el.textContent || '';
      if (t.endsWith('\\n')) t = t.slice(0, -1);
      return '\\n\\n\\u0060\\u0060\\u0060' + lang + '\\n' + t + '\\n\\u0060\\u0060\\u0060\\n\\n';

    case 'BLOCKQUOTE':
      if (o.viewport && outOfView(el)) return '';
      t = kids(el, ctx).trim();
      if (!t) return '';
      return '\\n\\n' + t.split('\\n').map(function(l) { return '> ' + l; }).join('\\n') + '\\n\\n';

    case 'UL': case 'OL':
      var inner = kids(el, {pre: false, ld: ctx.ld + 1, lt: T === 'OL' ? 'ol' : 'ul', td: ctx.td});
      return ctx.ld === 0
        ? '\\n\\n' + inner.trimEnd() + '\\n\\n'
        : '\\n' + inner.trimEnd() + '\\n';

    case 'LI':
      if (o.viewport && outOfView(el)) return '';
      var indent = '  '.repeat(Math.max(0, ctx.ld - 1));
      var bullet = ctx.lt === 'ol' ? '1. ' : '- ';
      t = kids(el, ctx).replace(/^\\s+/, '').trimEnd();
      return t ? indent + bullet + t + '\\n' : '';

    case 'DL':
      return '\\n\\n' + kids(el, ctx).trimEnd() + '\\n\\n';
    case 'DT':
      t = kids(el, ctx).trim();
      return t ? '\\n**' + t + '**\\n' : '';
    case 'DD':
      t = kids(el, ctx).trim();
      return t ? ': ' + t + '\\n' : '';

    case 'TABLE':
      if (o.viewport && outOfView(el)) return '';
      if (ctx.td > 0) return kids(el, ctx);
      return fmtTable(el, ctx);

    case 'BR': return '\\n';
    case 'HR':
      if (o.viewport && outOfView(el)) return '';
      return '\\n\\n---\\n\\n';

    case 'SUMMARY':
      t = kids(el, ctx).trim();
      return t ? '\\n**' + t + '**\\n' : '';
    case 'FIGCAPTION':
      t = kids(el, ctx).trim();
      return t ? '\\n*' + t + '*\\n' : '';

    case 'IFRAME':
      try {
        var idoc = el.contentDocument;
        if (idoc && idoc.body) return walk(idoc.body, ctx);
      } catch(e) {}
      var isrc = el.src || el.getAttribute('src');
      if (isrc) return '\\n\\n[iframe: ' + isrc + ']\\n\\n';
      return '';

    case 'SLOT':
      var asg = [];
      try { asg = el.assignedNodes({flatten: true}); } catch(e) {}
      if (!asg.length) return kids(el, ctx);
      var viaSlot = '';
      for (var si = 0; si < asg.length; si++) { slotted.add(asg[si]); viaSlot += walk(asg[si], ctx); }
      return viaSlot;

    default:
      return kids(el, ctx);
  }
}

var md = walk(root, {pre: false, ld: 0, lt: 'ul', td: 0});
var tidied = (${TIDY_MARKDOWN_SRC})(md);
return unseen > 0 ? tidied + '\\n\\n(' + unseen + ' piece(s) of text the person cannot see were left out of this page.)' : tidied;
})`
